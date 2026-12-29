import { resolveVixSrcClient } from "./vixsrcClient";
import { resolveEgyWatchOnPhone } from "./egyWatchClient";
import {
  fetchLarozaDetailAndEpisodes,
  fetchLarozaRamadanArchive,
  fetchLarozaSectionCatalog,
  isLarozaSyntheticId,
  resolveLarozaOnPhoneForTarget,
  searchLarozaCatalog,
} from "./larozaClient";
import { normalizeArabicTitle } from "./larozaLogic.mjs";
import { extractDirectStreamOnPhone, type ClientExtractDescriptor } from "./directClientExtractor";
import { ServerHealthGate } from "./serverHealth";
import { BODY_CAPS, readBoundedText } from "./boundedBody";
import { Image, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "./baseUrl";
import { secureFetch, secureStreamFetch } from "./secureApi";
import {
  resolveFilmImageUrl,
  normalizeFilmSummary,
  filterDisplayableFilms,
  type FilmDetail,
  type FilmEpisode,
  type FilmServerLink,
  type FilmSubtitleTrack,
  type FilmSummary,
  type TmdbMediaType,
} from "./filmCatalog";

export type FilmHomeFeed = {
  hero: FilmSummary[];
  trendingMovies: FilmSummary[];
  latestMovies: FilmSummary[];
  foreignMovies?: FilmSummary[];
  arabicMovies?: FilmSummary[];
  turkishMovies?: FilmSummary[];
  indianMovies?: FilmSummary[];
  asianMovies: FilmSummary[];
  popularSeries: FilmSummary[];
  latestSeries?: FilmSummary[];
  arabicSeries?: FilmSummary[];
  turkishSeries?: FilmSummary[];
  indianSeries?: FilmSummary[];
  asianSeries?: FilmSummary[];
  dubbedSeries?: FilmSummary[];
  topRated: FilmSummary[];
  animations: FilmSummary[];
  animationMovies?: FilmSummary[];
  animationSeries?: FilmSummary[];
};

export type FilmBrowseResponse = {
  results: FilmSummary[];
  items: FilmSummary[];
  page: number;
  totalPages: number;
  totalResults: number;
  hasNextPage: boolean;
};

function resolveAbsUrl(url: string | undefined, base: string): string {
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  return `${base}${url.startsWith("/") ? url : `/${url}`}`;
}

export const FILM_HOME_CACHE_KEY = "nova_film_home_cache_v8";

function prefetchHomePosters(feed: FilmHomeFeed) {
  try {
    const urls = new Set<string>();
    const addUrl = (u?: string | null) => {
      const r = resolveFilmImageUrl(u);
      if (r && r.startsWith("http")) urls.add(r);
    };
    // Prioritize ONLY immediately visible above-the-fold Hero (top 2) + first 8 cards
    // so Android's 6-socket HTTP pool renders visible posters instantaneously without contention.
    for (const h of (feed.hero || []).slice(0, 2)) {
      addUrl(h.backdropUrl || h.posterUrl);
    }
    for (const arr of [feed.trendingMovies, feed.latestMovies]) {
      for (const it of (arr || []).slice(0, 4)) {
        addUrl(it.posterUrl);
      }
    }
    Array.from(urls)
      .slice(0, 10)
      .forEach((u) => {
        Image.prefetch(u).catch(() => {});
      });
  } catch {}
}
let _memHomeFeed: FilmHomeFeed | undefined = undefined;

function normalizeHomeFeed(raw: any): FilmHomeFeed {
  const mapArr = (v: any) =>
    Array.isArray(v) ? filterDisplayableFilms(v.map(normalizeFilmSummary)) : [];
  return {
    hero: mapArr(raw?.hero),
    trendingMovies: mapArr(raw?.trendingMovies),
    latestMovies: mapArr(raw?.latestMovies),
    foreignMovies: mapArr(raw?.foreignMovies),
    arabicMovies: mapArr(raw?.arabicMovies),
    turkishMovies: mapArr(raw?.turkishMovies),
    indianMovies: mapArr(raw?.indianMovies),
    asianMovies: mapArr(raw?.asianMovies),
    popularSeries: mapArr(raw?.popularSeries),
    latestSeries: mapArr(raw?.latestSeries),
    arabicSeries: mapArr(raw?.arabicSeries),
    turkishSeries: mapArr(raw?.turkishSeries),
    indianSeries: mapArr(raw?.indianSeries),
    asianSeries: mapArr(raw?.asianSeries),
    dubbedSeries: mapArr(raw?.dubbedSeries),
    topRated: mapArr(raw?.topRated),
    animations: mapArr(raw?.animations),
    animationMovies: mapArr(raw?.animationMovies),
    animationSeries: mapArr(raw?.animationSeries),
  };
}

function hasHomeContent(feed?: FilmHomeFeed | null): feed is FilmHomeFeed {
  if (!feed) return false;
  return Boolean(
    feed.hero.length ||
      feed.trendingMovies.length ||
      feed.latestMovies.length ||
      feed.popularSeries.length ||
      feed.animations.length,
  );
}

export function getMemoryFilmHome(): FilmHomeFeed | undefined {
  return _memHomeFeed;
}

export function primeMemoryFilmHomeFromJson(rawJson: string | null | undefined): FilmHomeFeed | undefined {
  if (!rawJson) return _memHomeFeed;
  try {
    const parsed = normalizeHomeFeed(JSON.parse(rawJson));
    if (hasHomeContent(parsed)) {
      _memHomeFeed = parsed;
      prefetchHomePosters(parsed);
      return parsed;
    }
  } catch {}
  return _memHomeFeed;
}

export async function loadCachedFilmHome(): Promise<FilmHomeFeed | undefined> {
  if (_memHomeFeed) return _memHomeFeed;
  try {
    const raw = await AsyncStorage.getItem(FILM_HOME_CACHE_KEY);
    return primeMemoryFilmHomeFromJson(raw);
  } catch {
    return undefined;
  }
}

export async function fetchFilmHome(): Promise<FilmHomeFeed> {
  const base = getBaseUrl();
  const res = await secureFetch(`${base}/api/film/home`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = (await res.json()) as FilmHomeFeed;
  const normalized = normalizeHomeFeed(raw);
  if (hasHomeContent(normalized)) {
    _memHomeFeed = normalized;
    prefetchHomePosters(normalized);
    AsyncStorage.setItem(FILM_HOME_CACHE_KEY, JSON.stringify(normalized)).catch(() => {});
    scheduleBackgroundAnimWarm();
  }
  return normalized;
}

const LAROZA_BROWSE_CATEGORY_MAP: Record<string, string> = {
  arabic_series: "arabic-series46",
  turkish_series: "turkish-3isk-seriess48",
  dubbed_series: "english-series10",
  indian_series: "11indian-series",
  asian_series: "6-asya",
  ramadan_2026: "ramadan-2026",
  arabic_movies: "arabic-movies35",
  dubbed_movies: "7-aflammdblgh",
  turkish_movies: "8-aflam3isk",
  indian_movies: "indian-movies9",
  asian_movies: "6-asian-movies",
  tv_programs: "tv-programs12",
  plays: "masrh-5",
};

const LAROZA_ONLY_CATEGORIES = new Set([
  "ramadan_2026",
  "ramadan_archive",
  "dubbed_movies",
  "turkish_movies",
  "indian_series",
  "tv_programs",
  "plays",
]);

function mergeDedupFilmLists(primary: FilmSummary[], secondary: FilmSummary[]): FilmSummary[] {
  const out: FilmSummary[] = [];
  const seenKeys = new Set<string>();
  const addItem = (item: FilmSummary) => {
    const idKey = `${item.tmdbType}:${item.id}`;
    const normTitle = normalizeArabicTitle(item.titleAr || item.titleEn || "");
    const titleKey = normTitle ? `${item.tmdbType}:${normTitle}:${item.year || ""}` : idKey;
    if (seenKeys.has(idKey) || (normTitle && seenKeys.has(titleKey))) return;
    seenKeys.add(idKey);
    if (normTitle) seenKeys.add(titleKey);
    out.push(item);
  };
  primary.forEach(addItem);
  secondary.forEach(addItem);
  return out;
}

export async function fetchFilmBrowse(params: {
  category?: string;
  genre?: string;
  sort?: string;
  year?: string | number;
  page?: number;
  q?: string;
  query?: string;
}): Promise<FilmBrowseResponse> {
  const page = Number(params.page || 1);
  const category = String(params.category || "all");
  const searchVal = (params.q || params.query || "").trim();

  if (LAROZA_ONLY_CATEGORIES.has(category)) {
    const larozaRes =
      category === "ramadan_archive"
        ? await fetchLarozaRamadanArchive(page)
        : await fetchLarozaSectionCatalog(LAROZA_BROWSE_CATEGORY_MAP[category], page, {
            excludeAnime: true,
          });
    let items = larozaRes.items || [];
    if (searchVal) {
      const nq = normalizeArabicTitle(searchVal);
      items = items.filter((it) =>
        normalizeArabicTitle(`${it.titleAr} ${it.titleEn}`).includes(nq),
      );
    }
    const hasNext = Boolean(larozaRes.hasNextPage);
    return {
      results: items,
      items,
      page,
      totalPages: hasNext ? page + 1 : page,
      totalResults: items.length,
      hasNextPage: hasNext,
    };
  }

  const base = getBaseUrl();
  const qs = new URLSearchParams();
  if (params.category) qs.set("category", params.category);
  if (params.genre) qs.set("genre", params.genre);
  if (params.sort) qs.set("sort", params.sort);
  if (params.year) qs.set("year", String(params.year));
  if (params.page) qs.set("page", String(params.page));
  if (searchVal) qs.set("q", searchVal);

  const larozaSlug = LAROZA_BROWSE_CATEGORY_MAP[category];
  const shouldFetchLarozaSearch = Boolean(searchVal && searchVal.length >= 2 && category === "all");
  const shouldSupplementSection =
    Boolean(larozaSlug) &&
    !searchVal &&
    (!params.genre || params.genre === "الكل") &&
    !params.year;

  const backendPromise = secureFetch(`${base}/api/film/browse?${qs.toString()}`, {
    headers: { Accept: "application/json" },
  }).then(async (res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as any;
    const mappedResults = Array.isArray(data.results)
      ? data.results.map(normalizeFilmSummary)
      : Array.isArray(data.items)
        ? data.items.map(normalizeFilmSummary)
        : [];
    const filtered = searchVal ? mappedResults : filterDisplayableFilms(mappedResults);
    return {
      results: filtered,
      page: Number(data.page || page),
      totalPages: Number(data.totalPages || 1),
      totalResults: Number(data.totalResults || filtered.length),
      hasNextPage: Boolean(data.hasNextPage ?? page < Number(data.totalPages || 1)),
    };
  });

  const larozaPromise: Promise<FilmSummary[]> = shouldFetchLarozaSearch
    ? searchLarozaCatalog(searchVal, { page, excludeAnime: true })
        .then((r) => r.items)
        .catch(() => [])
    : shouldSupplementSection
      ? fetchLarozaSectionCatalog(larozaSlug, page, { excludeAnime: true })
          .then((r) => r.items)
          .catch(() => [])
      : Promise.resolve([]);

  const [backendSettled, larozaItems] = await Promise.all([
    backendPromise.catch((err) => err as Error),
    larozaPromise,
  ]);

  if (backendSettled instanceof Error) {
    if (larozaItems.length > 0) {
      return {
        results: larozaItems,
        items: larozaItems,
        page,
        totalPages: page + 1,
        totalResults: larozaItems.length,
        hasNextPage: true,
      };
    }
    throw backendSettled;
  }

  const merged = larozaItems.length > 0
    ? mergeDedupFilmLists(backendSettled.results, larozaItems)
    : backendSettled.results;

  return {
    results: merged,
    items: merged,
    page: backendSettled.page,
    totalPages: backendSettled.totalPages,
    totalResults: Math.max(backendSettled.totalResults, merged.length),
    hasNextPage: backendSettled.hasNextPage || larozaItems.length >= 15,
  };
}

export async function fetchFilmDetail(
  typeOrId: TmdbMediaType | number | string,
  maybeId?: number | string | TmdbMediaType,
): Promise<FilmDetail> {
  const base = getBaseUrl();
  let tmdbType: TmdbMediaType = "movie";
  let id: number | string;
  if (typeOrId === "movie" || typeOrId === "tv") {
    tmdbType = typeOrId;
    id = maybeId ?? "";
  } else {
    id = typeOrId;
    if (maybeId === "movie" || maybeId === "tv") {
      tmdbType = maybeId;
    }
  }
  if (isLarozaSyntheticId(id)) {
    const resLaroza = await fetchLarozaDetailAndEpisodes(Number(id));
    return resLaroza.detail;
  }
  const res = await secureFetch(
    `${base}/api/film/detail?type=${encodeURIComponent(tmdbType)}&id=${encodeURIComponent(String(id))}`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  const summary = normalizeFilmSummary(raw);
  return {
    ...raw,
    ...summary,
    relations: Array.isArray(raw?.relations)
      ? filterDisplayableFilms(raw.relations.map(normalizeFilmSummary))
      : [],
    recommendations: Array.isArray(raw?.recommendations)
      ? filterDisplayableFilms(raw.recommendations.map(normalizeFilmSummary))
      : [],
  } as FilmDetail;
}

export type FilmSeasonResult = FilmEpisode[] & { episodes: FilmEpisode[] };

export async function fetchFilmSeason(
  tmdbId: number | string,
  season: number,
): Promise<FilmSeasonResult> {
  if (isLarozaSyntheticId(tmdbId)) {
    const resLaroza = await fetchLarozaDetailAndEpisodes(Number(tmdbId));
    const eps = resLaroza.detail.episodes || [];
    return Object.assign(eps, { episodes: eps });
  }
  const base = getBaseUrl();
  const res = await secureFetch(
    `${base}/api/film/season?id=${encodeURIComponent(String(tmdbId))}&season=${season}`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { episodes?: FilmEpisode[] };
  const eps = data.episodes || [];
  return Object.assign(eps, { episodes: eps });
}

export async function fetchFilmSchedule(): Promise<FilmSummary[]> {
  const base = getBaseUrl();
  const res = await secureFetch(`${base}/api/film/schedule`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { items?: FilmSummary[] };
  return filterDisplayableFilms((data.items || []).map(normalizeFilmSummary));
}

export async function fetchFilmSubtitleTracks(params: {
  tmdbId: number | string;
  tmdbType?: TmdbMediaType;
  type?: TmdbMediaType;
  season: number;
  episode: number;
  title: string;
  signal?: AbortSignal;
}): Promise<FilmSubtitleTrack[]> {
  if (isLarozaSyntheticId(params.tmdbId)) return [];
  const base = getBaseUrl();
  try {
    const mediaType = params.tmdbType || params.type || "movie";
    const qs = new URLSearchParams({
      tmdbId: String(params.tmdbId),
      type: mediaType,
      season: String(params.season),
      ep: String(params.episode),
      title: params.title,
    });
    const res = await secureFetch(`${base}/api/film/subtitle-tracks?${qs.toString()}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { tracks?: FilmSubtitleTrack[] };
    return (data.tracks || []).map((t) => ({
      ...t,
      url: t.url.startsWith("/")
        ? resolveAbsUrl(t.url, base)
        : `${base}/api/anime/proxy-text?url=${encodeURIComponent(t.url)}`,
    }));
  } catch {
    return [];
  }
}

function unwrapPlainProxy(url: string): { url: string; referer?: string } {
  try {
    const parsed = new URL(url);
    if (!/\/api\/(?:anime|animation|film)\/(?:hls-proxy|video-proxy|download-mp4|seg-proxy)/.test(parsed.pathname)) {
      return { url };
    }
    const inner = (parsed.searchParams.get("url") || "").trim();
    if (!/^https?:\/\//i.test(inner)) return { url };
    const ref = (parsed.searchParams.get("ref") || parsed.searchParams.get("referer") || "").trim();
    return { url: inner, referer: /^https?:\/\//i.test(ref) ? ref : undefined };
  } catch {
    return { url };
  }
}

function normalizeServerFromSSE(raw: any, index: number, base: string): FilmServerLink | null {
  if (!raw || typeof raw !== "object") return null;
  // Direct CDN first: playback/download traffic stays on the phone.
  // A plain VPS proxy wrapper is unwrapped to its inner CDN URL; the
  // proxy form is only kept when no direct form exists at all.
  const directCandidate = resolveAbsUrl(raw.directUrl || raw.url, base);
  const unwrappedDirect = directCandidate ? unwrapPlainProxy(directCandidate) : { url: "" };
  const proxyUrl = resolveAbsUrl(raw.proxyUrl, base);
  const unwrappedProxy = proxyUrl ? unwrapPlainProxy(proxyUrl) : { url: "" };
  const directUrl = unwrappedDirect.url !== directCandidate
    ? unwrappedDirect.url
    : (directCandidate && !directCandidate.includes("/api/") ? directCandidate : (unwrappedProxy.url !== proxyUrl ? unwrappedProxy.url : directCandidate));
  const rawUrl = directUrl || proxyUrl;
  const unwrapReferer = unwrappedDirect.referer || unwrappedProxy.referer;
  if (!rawUrl || (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://"))) {
    return null;
  }

  const label = String(raw.label || raw.server || `سيرفر ${index + 1}`).trim();
  const lower = `${label} ${raw.tier || ""} ${raw.quality || ""}`.toLowerCase();
  let qualityTier: FilmServerLink["qualityTier"] = "HD";
  let quality = "720p HD";
  if (lower.includes("2160") || lower.includes("4k") || lower.includes("uhd")) {
    qualityTier = "4K";
    quality = "4K UHD";
  } else if (
    lower.includes("1080") ||
    lower.includes("fhd") ||
    lower.includes("bluray") ||
    lower.includes("vidfast") ||
    lower.includes("starcima") ||
    lower.includes("vaplayer") ||
    lower.includes("dulo") ||
    lower.includes("vidbolt")
  ) {
    qualityTier = "FHD";
    quality = "1080p FHD";
  } else if (lower.includes("480") || lower.includes("360") || lower.includes("sd")) {
    qualityTier = "SD";
    quality = lower.includes("480") ? "480p SD" : "360p SD";
  }

  if (rawUrl.includes("erebus.cursed.st")) return null;
  const isEmbed = Boolean(raw.isEmbed) || rawUrl.includes("mega.nz") || rawUrl.includes("mega.co.nz");
  const isHls =
    !isEmbed &&
    (raw.type === "hls" ||
      raw.kind === "hls" ||
      rawUrl.includes(".m3u8") ||
      rawUrl.includes("hls-proxy") ||
      rawUrl.includes("/hls/") ||
      rawUrl.includes("ex.divhard.com/api/media.php"));
  const kind: FilmServerLink["kind"] = isEmbed ? "embed" : isHls ? "hls" : "direct";
  const subRaw = raw.subtitleUrl
    ? resolveAbsUrl(raw.subtitleUrl, base)
    : (Array.isArray(raw.subtitles) && raw.subtitles[0]?.url
        ? resolveAbsUrl(String(raw.subtitles[0].url), base)
        : undefined);

  return {
    id: `${raw.site || "srv"}-${index}-${rawUrl.slice(-18)}`,
    name: label,
    label,
    url: !isEmbed ? directUrl || rawUrl : rawUrl,
    isEmbed,
    site: raw.site,
    quality,
    qualityTier,
    kind,
    type: kind,
    directUrl: !isEmbed ? directUrl || rawUrl : undefined,
    proxyUrl: proxyUrl && proxyUrl !== directUrl ? proxyUrl : undefined,
    embedUrl: isEmbed ? rawUrl : undefined,
    subtitleUrl: subRaw,
    headers: {
      ...(raw.headers && typeof raw.headers === "object" ? raw.headers : {}),
      ...(unwrapReferer && !(raw.headers?.Referer || raw.headers?.referer)
        ? { Referer: unwrapReferer }
        : {}),
    },
    hardsubbed: Boolean(raw.hardsubbed),
    note: isEmbed
      ? "مشغل مضمّن احتياطي"
      : isHls
        ? "بث مباشر HLS فائق السرعة"
        : "رابط فيديو مباشر عالي الجودة",
    isArabic:
      label.includes("عرب") ||
      label.includes("مدبلج") ||
      label.includes("مترجم") ||
      Boolean(subRaw),
  };
}

const SOURCES_CACHE_TTL = 10 * 60_000;

// Report the final merged scan outcome so the server availability map can
// hide titles confirmed empty by two separated full scans. Fire-and-forget.
function reportFilmAvailability(base: string, params: { tmdbId: number | string; season: number; episode: number }, mediaType: string, count: number): void {
  const id = Number(params.tmdbId) || 0;
  if (!id) return;
  void secureFetch(`${base}/api/film/availability/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, type: mediaType, season: params.season, episode: params.episode, count }),
  }).catch(() => {});
}

export async function streamFilmSources(params: {
  tmdbId: number | string;
  tmdbType?: TmdbMediaType;
  type?: TmdbMediaType;
  season: number;
  episode: number;
  title: string;
  titleAr?: string;
  titleEn?: string;
  year?: number | string;
  realTmdbId?: number | null;
  egyWatchId?: number | null;
  egyWatchType?: "movie" | "serie" | "anime" | null;
  larozaVid?: string | null;
  preferDubbed?: boolean;
  origLang?: string;
  forceRefresh?: boolean;
  onStatus?: (msg: string) => void;
  onSource: (srv: FilmServerLink) => void;
  onSourceVerified?: (srv: FilmServerLink) => void;
  onDone?: () => void;
  signal?: AbortSignal;
}): Promise<FilmServerLink[]> {
  const base = getBaseUrl();
  const mediaType: TmdbMediaType = params.tmdbType || params.type || "movie";
  const cacheKey = `film-srcs-v8-${mediaType}-${params.tmdbId}-s${params.season}-e${params.episode}`;
  const origLangLower = String(params.origLang || "").trim().toLowerCase();
  const isRegionalSkipCb =
    Boolean(params.preferDubbed) ||
    params.egyWatchType === "anime" ||
    ["ar", "tr", "hi", "ta", "te", "ml"].includes(origLangLower);

  const collected: FilmServerLink[] = [];
  const seen = new Set<string>();
  let doneSignaled = false;
  const signalDoneOnce = () => {
    if (doneSignaled) return;
    doneSignaled = true;
    params.onDone?.();
  };
  // Fast health probe (prewarm / fastest-start / failover knowledge only):
  // servers are NEVER deleted or reordered; they appear progressively in
  // original arrival order, annotated verified when the probe proved bytes flow.
  const healthGate = new ServerHealthGate<FilmServerLink>((item) => {
    collected.push(item);
    params.onSource(item);
    signalDoneOnce();
  }, params.signal, (item, result, score) => {
    const annotated = { ...item, verified: result.ok, verifiedMs: result.ms, healthScore: score };
    const idx = collected.findIndex((x) => (x.directUrl || x.url) === (item.directUrl || item.url));
    if (idx >= 0) collected[idx] = annotated;
    params.onSourceVerified?.(annotated);
  });
  const emitUnique = (item: FilmServerLink) => {
    const dedupeKey = item.directUrl || item.embedUrl || item.url || item.id;
    if (!dedupeKey || seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    healthGate.submit(item, {
      url: item.directUrl || item.url || item.embedUrl || "",
      headers: item.headers,
      kind: item.kind || item.type,
      isEmbed: item.isEmbed,
    });
  };

  let vixPromise: Promise<void> | null = null;
  const triggerVixSrc = (realId: number | null | undefined) => {
    if (isRegionalSkipCb || vixPromise || !realId || !Number.isFinite(Number(realId)) || Number(realId) <= 0) return;
    vixPromise = resolveVixSrcClient({
      tmdbId: Number(realId),
      type: mediaType,
      season: params.season,
      episode: params.episode,
      forceRefresh: params.forceRefresh,
      signal: params.signal,
    })
      .then((cbLink) => {
        if (cbLink && !params.signal?.aborted) {
          emitUnique(cbLink);
        }
      })
      .catch(() => {});
  };

  // Start client-side Cobalt (VixSrc) immediately if realTmdbId is already known from detail
  triggerVixSrc(params.realTmdbId);
  // Start direct client-side EgyWatch (EG, TK, UQ, EB, VS) immediately on phone (0% VPS load!)
  let egyWatchStartedKey = "";
  const egyWatchPromises: Promise<number>[] = [];
  const triggerEgyWatch = (
    realId?: number | null,
    metaEwId?: number | null,
    metaEwType?: "movie" | "serie" | "anime" | null,
    metaPreferDubbed?: boolean,
  ) => {
    const effEwId = Number(metaEwId || params.egyWatchId || 0) || 0;
    const effEwType = (metaEwType || params.egyWatchType || null) as "movie" | "serie" | "anime" | null;
    const runKey = effEwId ? `ew:${effEwId}:${effEwType || ""}` : "search";
    if (egyWatchStartedKey === runKey || (egyWatchStartedKey.startsWith("ew:") && runKey === "search")) return;
    if (!effEwId && !params.titleAr && !params.titleEn && !params.title) return;
    egyWatchStartedKey = runKey;
    const rawNum = Number(params.tmdbId || 0);
    const derivedTmdbId =
      realId && Number.isFinite(Number(realId)) && Number(realId) > 0
        ? Number(realId)
        : rawNum >= 1_800_000_000 && rawNum < 1_900_000_000
          ? rawNum - 1_800_000_000
          : rawNum >= 1_500_000_000 && rawNum < 1_650_000_000
            ? rawNum - 1_500_000_000
            : null;
    egyWatchPromises.push(
      resolveEgyWatchOnPhone({
        tmdbId: derivedTmdbId,
        tmdbType: mediaType,
        titleAr: params.titleAr || params.title,
        titleEn: params.titleEn || params.title,
        year: params.year,
        season: params.season,
        episode: params.episode,
        preferDubbed: Boolean(metaPreferDubbed || params.preferDubbed || effEwType === "anime"),
        egyWatchId: effEwId || null,
        egyWatchType: effEwType,
        forceRefresh: Boolean(params.forceRefresh),
        signal: params.signal,
        hasOtherServers: () => collected.length > 0,
        onSource: (srv) => {
          if (!params.signal?.aborted) emitUnique(srv);
        },
      }).catch(() => 0),
    );
  };
  const isLarozaNative = isLarozaSyntheticId(params.tmdbId) || Boolean(params.larozaVid);
  if (isLarozaNative) {
    params.onStatus?.("جاري فحص سيرفرات لاروزا المتعددة...");
    await resolveLarozaOnPhoneForTarget({
      tmdbId: params.tmdbId,
      larozaVid: params.larozaVid,
      tmdbType: mediaType,
      titleAr: params.titleAr || params.title,
      titleEn: params.titleEn || params.title,
      title: params.title,
      year: params.year,
      season: params.season,
      episode: params.episode,
      excludeAnime: true,
      forceRefresh: params.forceRefresh,
      signal: params.signal,
      onSource: (srv) => {
        if (!params.signal?.aborted) emitUnique(srv);
      },
    }).catch(() => 0);
    await healthGate.waitIdle(2800);
    params.onDone?.();
    return collected;
  }

  const larozaExtraPromises: Promise<number>[] = [];
  if (params.egyWatchType !== "anime" && (params.titleAr || params.titleEn || params.title)) {
    larozaExtraPromises.push(
      resolveLarozaOnPhoneForTarget({
        tmdbId: params.tmdbId,
        tmdbType: mediaType,
        titleAr: params.titleAr || params.title,
        titleEn: params.titleEn || params.title,
        title: params.title,
        year: params.year,
        season: params.season,
        episode: params.episode,
        excludeAnime: true,
        forceRefresh: params.forceRefresh,
        signal: params.signal,
        onSource: (srv) => {
          if (!params.signal?.aborted) emitUnique(srv);
        },
      }).catch(() => 0),
    );
  }

    triggerEgyWatch(params.realTmdbId);

  if (!params.forceRefresh) {
    try {
      // Cap the cache read: a slow AsyncStorage must not delay the SSE scan.
      const rawCache = await Promise.race([
        AsyncStorage.getItem(cacheKey),
        new Promise<null>((r) => setTimeout(() => r(null), 150)),
      ]);
      if (rawCache) {
        const parsed = JSON.parse(rawCache) as { ts: number; items: FilmServerLink[]; realTmdbId?: number | null };
        if (parsed?.items?.length > 0 && Date.now() - parsed.ts < SOURCES_CACHE_TTL) {
          triggerVixSrc(parsed.realTmdbId);
          parsed.items.forEach((item) => emitUnique(item));
          await healthGate.waitIdle(2500);
          if (collected.length > 0) {
            reportFilmAvailability(base, params, mediaType, collected.length);
            params.onDone?.();
            if (egyWatchPromises.length > 0 || vixPromise) {
              void Promise.allSettled([
                ...egyWatchPromises,
                ...(vixPromise ? [vixPromise] : []),
              ]);
            }
            return collected;
          }
          // No cached server could be emitted: fall through to a fresh scan.
          seen.clear();
        }
      }
    } catch {}
  }

  const qs = new URLSearchParams({
    tmdbId: String(params.tmdbId),
    type: mediaType,
    season: String(params.season),
    ep: String(params.episode),
    title: params.title,
    titleAr: params.titleAr || params.title,
    clientExtract: "1",
    skipServerEw: "1",
    ...(Platform.OS === "android" ? { ewDirectAll: "1" } : {}),
    ...(params.egyWatchId ? { ewId: String(params.egyWatchId) } : {}),
    ...(params.egyWatchType ? { ewType: params.egyWatchType } : {}),
    ...(params.preferDubbed ? { preferDubbed: "1" } : {}),
    ...(origLangLower ? { origLang: origLangLower } : {}),
    ...(params.year ? { year: String(params.year) } : {}),
  });

  let idxCounter = 0;
  // Bound phone-extraction concurrency: a batch of descriptors arriving
  // together otherwise congests the phone network and delays the first
  // playable server. Arrival order is preserved in the queue.
  let extractRunning = 0;
  const extractQueue: Array<() => void> = [];
  const runExtractBounded = async <T,>(fn: () => Promise<T>): Promise<T> => {
    // Budget 2 (was 4): EgyWatch (3) + VixSrc (1) + health probes (2) run
    // alongside this; the scan total stays in single digits.
    if (extractRunning >= 2) await new Promise<void>((r) => extractQueue.push(r));
    extractRunning += 1;
    try { return await fn(); } finally {
      extractRunning -= 1;
      extractQueue.shift()?.();
    }
  };
  let discoveredRealTmdbId: number | null = params.realTmdbId ? Number(params.realTmdbId) : null;
  const pendingExtracts: Promise<void>[] = [];
  const seenExtractEmbeds = new Set<string>();

  const processLineBatch = (chunkText: string, state: { currentEvent: string }) => {
    const lines = chunkText.split("\n");
    const tail = lines.pop() || "";
    for (const line of lines) {
      if (line === "") {
        state.currentEvent = "";
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        state.currentEvent = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith("data:")) continue;
      try {
        const data = JSON.parse(line.slice(5).trim());
        const ev = state.currentEvent || data.type || "";
        if (ev === "meta") {
          if (data.realTmdbId) {
            const rid = Number(data.realTmdbId);
            if (Number.isFinite(rid) && rid > 0) {
              discoveredRealTmdbId = rid;
              triggerVixSrc(rid);
            }
          }
          if (data.egyWatchId && Number(data.egyWatchId) > 0) {
            triggerEgyWatch(
              discoveredRealTmdbId,
              Number(data.egyWatchId),
              data.egyWatchType || null,
              Boolean(data.preferDubbed),
            );
          }
        } else if (ev === "status" && data.msg) {
          params.onStatus?.(String(data.msg));
        } else if (ev === "source" || (!ev && (data.url || data.directUrl || data.proxyUrl || data.clientExtract?.embedUrl))) {
          if (data.clientExtract && typeof data.clientExtract.embedUrl === "string" && data.clientExtract.embedUrl) {
            const desc: ClientExtractDescriptor = data.clientExtract;
            const extractKey = `${desc.hostKind || "standard"}|${desc.embedUrl}`;
            if (seenExtractEmbeds.has(extractKey)) continue;
            seenExtractEmbeds.add(extractKey);
            const extractIdx = idxCounter++;
            const job = runExtractBounded(() => extractDirectStreamOnPhone(desc, params.signal))
              .then((extracted) => {
                if (!extracted?.url || params.signal?.aborted) return;
                const mergedRaw = {
                  ...data,
                  url: extracted.url,
                  directUrl: extracted.url,
                  type: extracted.type,
                  kind: extracted.type === "hls" ? "hls" : "direct",
                  isEmbed: false,
                  headers: {
                    ...(data.headers && typeof data.headers === "object" ? data.headers : {}),
                    ...extracted.headers,
                  },
                };
                const norm = normalizeServerFromSSE(mergedRaw, extractIdx, base);
                if (norm) emitUnique(norm);
              })
              .catch(() => {});
            pendingExtracts.push(job);
            continue;
          }
          const normalized = normalizeServerFromSSE(data, idxCounter++, base);
          if (!normalized) continue;
          emitUnique(normalized);
        }
      } catch {}
    }
    return tail;
  };

  try {
    const response = await secureStreamFetch(`${base}/api/film/sources-stream?${qs.toString()}`, {
      signal: params.signal,
    });
    if (!response.ok) {
      params.onDone?.();
      return collected;
    }

    const state = { currentEvent: "" };
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sseBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBytes += value?.length || 0;
        // Cap the stream: a runaway/looping SSE body must not grow the
        // JS heap without bound while extractions run beside it.
        if (sseBytes > BODY_CAPS.sse) { try { await reader.cancel(); } catch {} break; }
        buffer += decoder.decode(value, { stream: true });
        buffer = processLineBatch(buffer, state);
        if (buffer.length > 256 * 1024) buffer = ""; // no newline in 256KiB: drop the junk tail
      }
      if (buffer.trim()) processLineBatch(`${buffer}\n\n`, state);
    } else {
      const fullText = await readBoundedText(response, { maxBytes: BODY_CAPS.sse, timeoutMs: 15000 });
      processLineBatch(`${fullText}\n\n`, state);
    }
  } catch {
    // Graceful stop on network abort/timeout
  }

  const allPending = [
    ...pendingExtracts,
    ...egyWatchPromises,
    ...larozaExtraPromises,
    ...(vixPromise ? [vixPromise] : []),
  ];
  // Progressive display: once at least one server is on screen, stop the
  // scanning indicator immediately instead of waiting for the slowest
  // provider/extractor. Remaining providers keep streaming in background
  // and the cache is written when they settle.
  if (collected.length > 0) {
    reportFilmAvailability(base, params, mediaType, collected.length);
    params.onDone?.();
    void Promise.allSettled(allPending).then(() => healthGate.waitIdle(2000)).then(() => {
      const cacheableBg = collected.filter((item) => !item.clientSideOnly);
      if (cacheableBg.length > 0 && !params.signal?.aborted) {
        AsyncStorage.setItem(
          cacheKey,
          JSON.stringify({ ts: Date.now(), items: cacheableBg, realTmdbId: discoveredRealTmdbId }),
        ).catch(() => {});
      }
    });
    return collected;
  }
  if (allPending.length > 0 || healthGate.candidates > 0) {
    // No verified server yet: wait for pending providers/probes, capped so a
    // single hung extractor cannot stall the empty-state/fallback path.
    await Promise.race([
      Promise.allSettled(allPending).then(() => healthGate.waitIdle(2000)),
      new Promise((r) => setTimeout(r, 6000)),
    ]);
    await healthGate.waitIdle(1500);
  }

  // Safety fallback: if Android direct extraction + SSE returned 0 servers (e.g. local ISP blocked
  // EgyWatch/XFileSharing domains on the phone), silently retry via VPS proxy once with a tight cap.
  if (Platform.OS === "android" && collected.length === 0 && !params.signal?.aborted) {
    const fbCtrl = new AbortController();
    const fbTimer = setTimeout(() => fbCtrl.abort(), 5500);
    const onOuterAbort = () => fbCtrl.abort();
    params.signal?.addEventListener("abort", onOuterAbort, { once: true });
    try {
      const fbQs = new URLSearchParams(qs);
      fbQs.delete("ewDirectAll");
      fbQs.set("skipServerEw", "0");
      const fbRes = await secureStreamFetch(`${base}/api/film/sources-stream?${fbQs.toString()}`, {
        signal: fbCtrl.signal,
      });
      if (fbRes.ok) {
        const fbState = { currentEvent: "" };
        if (fbRes.body && typeof fbRes.body.getReader === "function") {
          const reader = fbRes.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let sseBytes = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            sseBytes += value?.length || 0;
            // Cap the stream: a runaway/looping SSE body must not grow the
            // JS heap without bound while extractions run beside it.
            if (sseBytes > BODY_CAPS.sse) { try { await reader.cancel(); } catch {} break; }
            buffer += decoder.decode(value, { stream: true });
            buffer = processLineBatch(buffer, fbState);
            if (buffer.length > 256 * 1024) buffer = ""; // no newline in 256KiB: drop the junk tail
          }
          if (buffer.trim()) processLineBatch(`${buffer}\n\n`, fbState);
        } else {
          const fullText = await readBoundedText(fbRes, { maxBytes: BODY_CAPS.sse, timeoutMs: 15000 });
          processLineBatch(`${fullText}\n\n`, fbState);
        }
      }
    } catch {
      // Non-fatal fallback
    } finally {
      clearTimeout(fbTimer);
      params.signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  await healthGate.waitIdle(1500);
  const cacheable = collected.filter((item) => !item.clientSideOnly);
  if (cacheable.length > 0) {
    AsyncStorage.setItem(
      cacheKey,
      JSON.stringify({ ts: Date.now(), items: cacheable, realTmdbId: discoveredRealTmdbId }),
    ).catch(() => {});
  }
  if (!params.signal?.aborted) reportFilmAvailability(base, params, mediaType, collected.length);
  params.onDone?.();
  return collected;
}

export async function resolveFilmSource(params: {
  sourceId: string;
  tmdbId: number | string;
  tmdbType?: TmdbMediaType;
  type?: TmdbMediaType;
  season: number;
  episode: number;
  title: string;
  quality?: string;
}): Promise<FilmServerLink | null> {
  const base = getBaseUrl();
  try {
    const mediaType = params.tmdbType || params.type || "movie";
    const res = await secureFetch(`${base}/api/film/source-resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceId: params.sourceId,
        tmdbId: String(params.tmdbId),
        type: mediaType,
        season: params.season,
        ep: params.episode,
        title: params.title,
        quality: params.quality || "",
      }),
    });
    if (!res.ok) return null;
    const raw = await res.json();
    return normalizeServerFromSSE(raw, 0, base);
  } catch {
    return null;
  }
}

export function resolveFilmPlayableUrl(srv: Partial<FilmServerLink> | null | undefined): string {
  if (!srv) return "";
  const base = getBaseUrl();
  const target = srv.directUrl || srv.url || srv.proxyUrl || srv.embedUrl || "";
  return resolveAbsUrl(target, base);
}


export type AnimTabKey = "animation_movies" | "animation_series";

type AnimPageCacheEntry = {
  items: FilmSummary[];
  page: number;
  totalPages: number;
  ts: number;
};

const ANIM_MEM_CACHE = new Map<string, AnimPageCacheEntry>();
const ANIM_CACHE_TTL_MS = 15 * 60_000;
const PREFETCHED_POSTERS = new Set<string>();
let _warmStarted = false;

export function toFastGridPosterUrl(url?: string | null): string | undefined {
  const resolved = resolveFilmImageUrl(url);
  if (!resolved) return undefined;
  if (resolved.includes("image.tmdb.org/t/p/")) {
    return resolved.replace(/\/t\/p\/(?:original|w1280|w780|w500)\//i, "/t/p/w342/");
  }
  return resolved;
}

export function normalizeAnimGridSummary(raw: any): FilmSummary {
  const item = normalizeFilmSummary(raw);
  const fastPoster = toFastGridPosterUrl(item.posterUrl);
  return fastPoster && fastPoster !== item.posterUrl ? { ...item, posterUrl: fastPoster } : item;
}

export function animCacheKey(tab: AnimTabKey, page = 1, q = ""): string {
  return `${tab}|p${page}|q=${q.trim().toLowerCase()}`;
}

export function getMemoryAnimPage(tab: AnimTabKey, page = 1, q = ""): AnimPageCacheEntry | null {
  const key = animCacheKey(tab, page, q);
  const hit = ANIM_MEM_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > ANIM_CACHE_TTL_MS) {
    ANIM_MEM_CACHE.delete(key);
    return null;
  }
  ANIM_MEM_CACHE.delete(key);
  ANIM_MEM_CACHE.set(key, hit);
  return hit;
}

export function setMemoryAnimPage(tab: AnimTabKey, page: number, q: string, items: FilmSummary[], totalPages: number): void {
  const key = animCacheKey(tab, page, q);
  const mapped = items.map(normalizeAnimGridSummary);
  const normalized = q.trim() ? mapped : filterDisplayableFilms(mapped);
  if (ANIM_MEM_CACHE.size >= 40) {
    const oldest = ANIM_MEM_CACHE.keys().next().value;
    if (oldest) ANIM_MEM_CACHE.delete(oldest);
  }
  ANIM_MEM_CACHE.set(key, { items: normalized, page, totalPages, ts: Date.now() });
  if (page === 1 && !q.trim() && normalized.length > 0) {
    AsyncStorage.setItem(
      `nova_film_anim_p1_${tab}_v2`,
      JSON.stringify({ items: normalized.slice(0, 24), totalPages }),
    ).catch(() => {});
  }
}

export async function loadDiskAnimPage(tab: AnimTabKey): Promise<AnimPageCacheEntry | null> {
  const mem = getMemoryAnimPage(tab, 1, "");
  if (mem) return mem;
  try {
    const raw = await AsyncStorage.getItem(`nova_film_anim_p1_${tab}_v2`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed?.items)
      ? filterDisplayableFilms<FilmSummary>(parsed.items.map(normalizeAnimGridSummary).filter((x: FilmSummary) => x && x.id))
      : [];
    if (items.length === 0) return null;
    const totalPages = Number(parsed?.totalPages || 25);
    const entry: AnimPageCacheEntry = { items, page: 1, totalPages, ts: Date.now() - (ANIM_CACHE_TTL_MS - 60_000) };
    ANIM_MEM_CACHE.set(animCacheKey(tab, 1, ""), entry);
    return entry;
  } catch {
    return null;
  }
}

export function getHomeSeedAnimItems(tab: AnimTabKey): FilmSummary[] {
  const home = _memHomeFeed;
  if (!home) return [];
  const list = tab === "animation_movies" ? home.animationMovies : home.animationSeries;
  return Array.isArray(list) ? list.map(normalizeAnimGridSummary) : [];
}

export function prefetchAnimPosterBatch(items: FilmSummary[], limit = 18): void {
  const urls: string[] = [];
  for (let i = 0; i < items.length && urls.length < limit; i++) {
    const u = toFastGridPosterUrl(items[i]?.posterUrl || items[i]?.backdropUrl);
    if (!u || PREFETCHED_POSTERS.has(u)) continue;
    if (PREFETCHED_POSTERS.size >= 260) {
      const oldest = PREFETCHED_POSTERS.values().next().value;
      if (oldest) PREFETCHED_POSTERS.delete(oldest);
    }
    PREFETCHED_POSTERS.add(u);
    urls.push(u);
  }
  for (const u of urls) {
    Image.prefetch(u).catch(() => {});
  }
}

export async function prefetchAnimTabPage(tab: AnimTabKey): Promise<FilmSummary[] | null> {
  const existing = getMemoryAnimPage(tab, 1, "");
  if (existing && existing.items.length > 0) {
    prefetchAnimPosterBatch(existing.items, 6);
    return existing.items;
  }
  try {
    const res = await fetchFilmBrowse({ category: tab, sort: "popularity", page: 1 });
    if (res.results.length > 0) {
      setMemoryAnimPage(tab, 1, "", res.results, res.totalPages || 25);
      prefetchAnimPosterBatch(res.results, 6);
      return res.results;
    }
  } catch {}
  return null;
}

export function scheduleBackgroundAnimWarm(): void {
  if (_warmStarted) return;
  _warmStarted = true;
  // Delay background off-screen tab warming by 5s so visible Home posters get 100% of Android's HTTP pool on first open!
  setTimeout(() => {
    void (async () => {
      await Promise.allSettled([
        loadDiskAnimPage("animation_movies"),
        loadDiskAnimPage("animation_series"),
        loadDiskBrowsePage("all"),
        loadDiskBrowsePage("movie"),
        loadDiskBrowsePage("series"),
      ]);
      const tasks = [
        () => prefetchBrowseCategoryPage("movie", "الكل", "popularity", "", 1),
        () => prefetchBrowseCategoryPage("series", "الكل", "popularity", "", 1),
        () => prefetchBrowseCategoryPage("kdrama", "الكل", "popularity", "", 1),
        () => prefetchBrowseCategoryPage("turkish_series", "الكل", "popularity", "", 1),
        () => prefetchBrowseCategoryPage("arabic_series", "الكل", "popularity", "", 1),
        () => prefetchAnimTabPage("animation_movies"),
        () => prefetchAnimTabPage("animation_series"),
      ];
      for (const run of tasks) {
        await run().catch(() => {});
        await new Promise((r) => setTimeout(r, 900));
      }
    })();
  }, 5000);
}


type BrowseMemEntry = {
  items: FilmSummary[];
  page: number;
  totalPages: number;
  totalResults: number;
  ts: number;
};

const BROWSE_MEM_CACHE = new Map<string, BrowseMemEntry>();
const BROWSE_MEM_TTL_MS = 10 * 60_000;

export function browseCacheKey(
  category = "all",
  genre = "الكل",
  sort = "popularity",
  year = "",
  page = 1,
): string {
  return `${category || "all"}|${genre || "الكل"}|${sort || "popularity"}|${year || ""}|p${page}`;
}

export function getMemoryBrowsePage(
  category = "all",
  genre = "الكل",
  sort = "popularity",
  year = "",
  page = 1,
): BrowseMemEntry | null {
  const key = browseCacheKey(category, genre, sort, year, page);
  const hit = BROWSE_MEM_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > BROWSE_MEM_TTL_MS) {
    BROWSE_MEM_CACHE.delete(key);
    return null;
  }
  BROWSE_MEM_CACHE.delete(key);
  BROWSE_MEM_CACHE.set(key, hit);
  return hit;
}

export function setMemoryBrowsePage(
  category: string,
  genre: string,
  sort: string,
  year: string,
  page: number,
  items: FilmSummary[],
  totalPages: number,
  totalResults: number,
): void {
  const normalized = filterDisplayableFilms(items.map(normalizeAnimGridSummary));
  const key = browseCacheKey(category, genre, sort, year, page);
  if (BROWSE_MEM_CACHE.size >= 80) {
    const oldest = BROWSE_MEM_CACHE.keys().next().value;
    if (oldest) BROWSE_MEM_CACHE.delete(oldest);
  }
  BROWSE_MEM_CACHE.set(key, {
    items: normalized,
    page,
    totalPages,
    totalResults,
    ts: Date.now(),
  });
  if (
    page === 1 &&
    (!genre || genre === "الكل") &&
    (!sort || sort === "popularity") &&
    !year &&
    normalized.length > 0
  ) {
    AsyncStorage.setItem(
      `nova_film_browse_p1_${category || "all"}_v2`,
      JSON.stringify({
        items: normalized.slice(0, 24),
        totalPages,
        totalResults,
      }),
    ).catch(() => {});
  }
}

export async function loadDiskBrowsePage(category = "all"): Promise<BrowseMemEntry | null> {
  const mem = getMemoryBrowsePage(category, "الكل", "popularity", "", 1);
  if (mem) return mem;
  try {
    const raw = await AsyncStorage.getItem(`nova_film_browse_p1_${category || "all"}_v2`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed?.items)
      ? filterDisplayableFilms<FilmSummary>(parsed.items.map(normalizeAnimGridSummary).filter((x: FilmSummary) => x && x.id))
      : [];
    if (items.length === 0) return null;
    const entry: BrowseMemEntry = {
      items,
      page: 1,
      totalPages: Number(parsed?.totalPages || 25),
      totalResults: Number(parsed?.totalResults || items.length),
      ts: Date.now() - (BROWSE_MEM_TTL_MS - 60_000),
    };
    BROWSE_MEM_CACHE.set(browseCacheKey(category, "الكل", "popularity", "", 1), entry);
    return entry;
  } catch {
    return null;
  }
}

export function getHomeSeedBrowseItems(category = "all"): FilmSummary[] {
  const home = _memHomeFeed;
  if (!home) return [];
  let list: FilmSummary[] = [];
  switch (category) {
    case "movie":
    case "foreign_movies":
      list = [...(home.trendingMovies || []), ...(home.latestMovies || [])];
      break;
    case "series":
    case "foreign_series":
      list = [...(home.popularSeries || []), ...(home.latestSeries || [])];
      break;
    case "top_rated":
      list = home.topRated || [];
      break;
    case "asian":
    case "asian_movies":
      list = home.asianMovies || [];
      break;
    case "kdrama":
    case "asian_series":
      list = home.asianSeries || [];
      break;
    case "turkish_series":
      list = home.turkishSeries || [];
      break;
    case "arabic_series":
      list = home.arabicSeries || [];
      break;
    case "animation_movies":
      list = home.animationMovies || [];
      break;
    case "animation_series":
      list = home.animationSeries || [];
      break;
    case "animation":
      list = [...(home.animationMovies || []), ...(home.animationSeries || [])];
      break;
    case "all": {
      const m = home.trendingMovies || [];
      const s = home.popularSeries || [];
      for (let i = 0; i < Math.max(m.length, s.length); i++) {
        if (m[i]) list.push(m[i]);
        if (s[i]) list.push(s[i]);
      }
      break;
    }
    default:
      list = [];
  }
  const seen = new Set<string>();
  const out: FilmSummary[] = [];
  for (const it of list) {
    const k = `${it.tmdbType}:${it.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(normalizeAnimGridSummary(it));
  }
  return out.slice(0, 24);
}

export async function prefetchBrowseCategoryPage(
  category: string,
  genre = "الكل",
  sort = "popularity",
  year = "",
  page = 1,
): Promise<FilmSummary[] | null> {
  const existing = getMemoryBrowsePage(category, genre, sort, year, page);
  if (existing && existing.items.length > 0) {
    prefetchAnimPosterBatch(existing.items, 12);
    return existing.items;
  }
  try {
    const res = await fetchFilmBrowse({
      category,
      genre,
      sort,
      year: year ? Number(year) : undefined,
      page,
    });
    if (res.results.length > 0) {
      setMemoryBrowsePage(
        category,
        genre,
        sort,
        year,
        page,
        res.results,
        res.totalPages || 25,
        res.totalResults || res.results.length,
      );
      prefetchAnimPosterBatch(res.results, 12);
      return res.results;
    }
  } catch {}
  return null;
}

export { resolveFilmImageUrl };
