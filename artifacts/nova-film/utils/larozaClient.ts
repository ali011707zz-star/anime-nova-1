/**
 * Zero-VPS Laroza Client for Nova Film.
 * Fetches categories, live search, series/movie details, meta-refresh redirects,
 * and resolves 10–14 video servers directly on the user's device.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { extractDirectStreamOnPhone } from "./directClientExtractor";
import {
  type FilmDetail,
  type FilmEpisode,
  type FilmMediaType,
  type FilmServerLink,
  type FilmSummary,
  type TmdbMediaType,
  normalizeFilmSummary,
} from "./filmCatalog";
import {
  type LarozaCatalogItem,
  type LarozaClassifiedServer,
  LAROZA_BASES,
  LAROZA_MOBILE_UA,
  LAROZA_NOVA_FILM_SECTIONS,
  buildLarozaSeriesKey,
  buildPlayerUrlCandidates,
  cleanLarozaCardTitle,
  extractMediaStreamsFromHostHtml,
  groupLarozaEpisodesToShows,
  isAnimeExcludedSlug,
  isSectionSeriesDefault,
  larozaVidToSyntheticId,
  matchLarozaSearchCandidate,
  parseLarozaCategoryItems,
  parseLarozaMetaRefreshVid,
  parseLarozaPlayServers,
  parseLarozaVideoDetail,
} from "./larozaLogic.mjs";

const REGISTRY_STORAGE_KEY = "nova_laroza_registry_v1";
const SECTION_DISK_PREFIX = "nova_laroza_sec_v1_";
const SECTION_CACHE_TTL_MS = 5 * 60_000;
const DETAIL_CACHE_TTL_MS = 30 * 60_000;
const SOURCES_CACHE_TTL_MS = 3 * 60_000;
const MATCH_CACHE_TTL_MS = 30 * 60_000;

const RAMADAN_ARCHIVE_SLUGS = [
  "13-ramadan-2025",
  "30-ramadan-2024",
  "10-ramadan-2023",
  "39ramadan-2022",
  "24ramadan-2021",
  "9ramadan-2020",
  "ramadan-2019",
];

let _activeBase = LAROZA_BASES[0];
let _registryLoaded = false;

const _vidToItem = new Map<string, LarozaCatalogItem>();
const _synIdToVid = new Map<number, string>();
const _showEpisodesByVid = new Map<string, { ts: number; map: Record<number, string>; episodes: FilmEpisode[]; detail?: FilmDetail }>();
const _sectionCache = new Map<string, { ts: number; items: FilmSummary[]; rawItems: LarozaCatalogItem[]; hasNextPage: boolean }>();
const _searchCache = new Map<string, { ts: number; items: FilmSummary[]; rawItems: LarozaCatalogItem[] }>();
const _tmdbMatchCache = new Map<string, { ts: number; vid: string | null }>();
const _vidSourcesCache = new Map<string, { ts: number; items: FilmServerLink[] }>();

async function fetchTextWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<{ ok: boolean; status: number; finalUrl: string; text: string }> {
  if (outerSignal?.aborted) {
    return { ok: false, status: 0, finalUrl: url, text: "" };
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const reqPromise = (async () => {
      const res = await fetch(url, {
        method: "GET",
        headers,
        redirect: "follow",
        signal: ctrl.signal,
      });
      const text = res.ok ? await res.text() : "";
      return {
        ok: res.ok && text.length > 0,
        status: res.status,
        finalUrl: res.url || url,
        text,
      };
    })();
    const timeoutPromise = new Promise<{ ok: boolean; status: number; finalUrl: string; text: string }>((resolve) => {
      timer = setTimeout(() => {
        try { ctrl.abort(); } catch {}
        resolve({ ok: false, status: 0, finalUrl: url, text: "" });
      }, timeoutMs);
    });
    return await Promise.race([reqPromise, timeoutPromise]);
  } catch {
    return { ok: false, status: 0, finalUrl: url, text: "" };
  } finally {
    if (timer) clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

async function fetchLarozaPath(
  pathWithLeadingSlash: string,
  signal?: AbortSignal,
  timeoutMs = 4500,
): Promise<{ base: string; html: string; finalUrl: string } | null> {
  if (Platform.OS === "web") return null;
  if (signal?.aborted) return null;
  const bases = [_activeBase, ...LAROZA_BASES.filter((b) => b !== _activeBase)].slice(0, 2);
  for (const base of bases) {
    if (signal?.aborted) return null;
    const url = `${base}${pathWithLeadingSlash}`;
    const res = await fetchTextWithTimeout(
      url,
      {
        "User-Agent": LAROZA_MOBILE_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
        Referer: `${base}/`,
      },
      timeoutMs,
      signal,
    );
    if (res.ok && res.text.length > 120) {
      let resolvedBase = base;
      try {
        resolvedBase = new URL(res.finalUrl || url).origin;
      } catch {}
      _activeBase = resolvedBase;
      return { base: resolvedBase, html: res.text, finalUrl: res.finalUrl };
    }
  }
  return null;
}

async function ensureRegistryLoaded(): Promise<void> {
  if (_registryLoaded) return;
  _registryLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(REGISTRY_STORAGE_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw) as LarozaCatalogItem[];
    if (!Array.isArray(arr)) return;
    for (const it of arr) {
      if (it?.vid && typeof it.syntheticId === "number") {
        _vidToItem.set(it.vid, it);
        _synIdToVid.set(it.syntheticId, it.vid);
      }
    }
  } catch {}
}

let _saveRegistryTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSaveRegistry(): void {
  if (_saveRegistryTimer) return;
  _saveRegistryTimer = setTimeout(() => {
    _saveRegistryTimer = null;
    try {
      const entries = Array.from(_vidToItem.values()).slice(-220);
      void AsyncStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(entries)).catch(() => {});
    } catch {}
  }, 600);
}

export function registerLarozaItems(items: LarozaCatalogItem[]): void {
  if (!Array.isArray(items) || items.length === 0) return;
  for (const it of items) {
    if (!it?.vid) continue;
    const sid = Number.isFinite(it.syntheticId) ? it.syntheticId : larozaVidToSyntheticId(it.vid);
    const entry: LarozaCatalogItem = { ...it, syntheticId: sid };
    _vidToItem.set(entry.vid, entry);
    _synIdToVid.set(sid, entry.vid);
  }
  scheduleSaveRegistry();
}

export async function resolveSyntheticIdToVid(syntheticId: number): Promise<{
  vid: string | null;
  item: LarozaCatalogItem | null;
}> {
  await ensureRegistryLoaded();
  const cachedVid = _synIdToVid.get(syntheticId) || null;
  if (cachedVid) {
    return { vid: cachedVid, item: _vidToItem.get(cachedVid) || null };
  }
  return { vid: null, item: null };
}

export function isLarozaSyntheticId(id: number | string | null | undefined): boolean {
  const n = Number(id || 0);
  return Number.isFinite(n) && n <= -100_000_000;
}

export function larozaItemToFilmSummary(item: LarozaCatalogItem): FilmSummary & {
  larozaVid: string;
  larozaSection: string;
  sourceProvider: "laroza";
} {
  const secMeta = LAROZA_NOVA_FILM_SECTIONS[item.section];
  const isSeries =
    !item.isMovie && (item.episodeNumber !== null || isSectionSeriesDefault(item.section));
  const tmdbType: TmdbMediaType = isSeries ? "tv" : "movie";
  const mediaType: FilmMediaType = isSeries ? "series" : "movie";
  const cleanName = cleanLarozaCardTitle(item.seriesTitle || item.displayTitle || item.title, isSeries);
  const synId = Number.isFinite(item.syntheticId) ? item.syntheticId : larozaVidToSyntheticId(item.vid);
  const year = item.year || 2025;
  const audioLabel = item.isDubbed ? "مدبلج عربي" : item.isSubbed ? "مترجم" : "عربي";
  const categoryLabel =
    secMeta?.label ||
    (tmdbType === "tv" ? "مسلسلات عربية" : "أفلام عربية");

  return {
    ...normalizeFilmSummary({
      id: synId,
      tmdbType,
      mediaType,
      kind: mediaType,
      titleAr: cleanName || item.title,
      titleEn: cleanName || item.title,
      overviewAr: "",
      posterUrl: item.poster,
      backdropUrl: item.poster,
      year,
      imdbRating: 0,
      qualityBadge: "1080p HD",
      audioLabel,
      categoryLabel,
      genres: [categoryLabel],
      originalLanguage: item.section.includes("arabic") || item.section.includes("ramadan") || item.section === "masrh-5" || item.section === "tv-programs12" ? "ar" : undefined,
      durationOrSeasons: item.duration || (item.episodeCount && item.episodeCount > 1 ? `${item.episodeCount} حلقات` : undefined),
    }),
    larozaVid: item.vid,
    larozaSection: item.section,
    sourceProvider: "laroza",
  };
}

export async function fetchLarozaSectionCatalog(
  sectionSlug: string,
  page = 1,
  options?: { groupSeries?: boolean; excludeAnime?: boolean; signal?: AbortSignal },
): Promise<{ items: FilmSummary[]; rawItems: LarozaCatalogItem[]; hasNextPage: boolean }> {
  const excludeAnime = options?.excludeAnime !== false;
  if (excludeAnime && isAnimeExcludedSlug(sectionSlug)) {
    return { items: [], rawItems: [], hasNextPage: false };
  }
  const groupSeries = options?.groupSeries ?? isSectionSeriesDefault(sectionSlug);
  const cacheKey = `${sectionSlug}|p${page}|g${groupSeries ? 1 : 0}`;
  const mem = _sectionCache.get(cacheKey);
  if (mem && Date.now() - mem.ts < SECTION_CACHE_TTL_MS) {
    return { items: mem.items, rawItems: mem.rawItems, hasNextPage: mem.hasNextPage };
  }

  const res = await fetchLarozaPath(
    `/category.php?cat=${encodeURIComponent(sectionSlug)}&page=${page}`,
    options?.signal,
  );
  if (!res) {
    if (page === 1) {
      try {
        const rawDisk = await AsyncStorage.getItem(`${SECTION_DISK_PREFIX}${cacheKey}`);
        if (rawDisk) {
          const parsed = JSON.parse(rawDisk) as { items: FilmSummary[]; rawItems: LarozaCatalogItem[] };
          if (parsed?.rawItems?.length) {
            registerLarozaItems(parsed.rawItems);
            return { items: parsed.items, rawItems: parsed.rawItems, hasNextPage: true };
          }
        }
      } catch {}
    }
    return { items: [], rawItems: [], hasNextPage: false };
  }

  let parsedItems = parseLarozaCategoryItems(res.html, res.base, sectionSlug);
  if (excludeAnime) {
    parsedItems = parsedItems.filter((it) => !isAnimeExcludedSlug(it.section));
  }
  registerLarozaItems(parsedItems);

  const grouped = groupSeries ? groupLarozaEpisodesToShows(parsedItems, sectionSlug) : parsedItems;
  registerLarozaItems(grouped);
  const summaries = grouped.map(larozaItemToFilmSummary);
  const hasNextPage = res.html.includes(`page=${page + 1}`) || parsedItems.length >= 20;

  _sectionCache.set(cacheKey, {
    ts: Date.now(),
    items: summaries,
    rawItems: grouped,
    hasNextPage,
  });

  if (page === 1 && summaries.length > 0) {
    AsyncStorage.setItem(
      `${SECTION_DISK_PREFIX}${cacheKey}`,
      JSON.stringify({ items: summaries.slice(0, 30), rawItems: grouped.slice(0, 30) }),
    ).catch(() => {});
  }

  return { items: summaries, rawItems: grouped, hasNextPage };
}

export async function fetchLarozaRamadanArchive(
  page = 1,
  signal?: AbortSignal,
): Promise<{ items: FilmSummary[]; hasNextPage: boolean }> {
  const slugIndex = (page - 1) % RAMADAN_ARCHIVE_SLUGS.length;
  const subPage = Math.floor((page - 1) / RAMADAN_ARCHIVE_SLUGS.length) + 1;
  const slug = RAMADAN_ARCHIVE_SLUGS[slugIndex];
  const res = await fetchLarozaSectionCatalog(slug, subPage, {
    groupSeries: true,
    excludeAnime: true,
    signal,
  });
  return {
    items: res.items,
    hasNextPage: page < RAMADAN_ARCHIVE_SLUGS.length * 2,
  };
}

export async function searchLarozaCatalog(
  query: string,
  options?: { page?: number; excludeAnime?: boolean; signal?: AbortSignal },
): Promise<{ items: FilmSummary[]; rawItems: LarozaCatalogItem[] }> {
  const cleanQ = String(query || "").trim();
  if (cleanQ.length < 2) return { items: [], rawItems: [] };
  const page = options?.page || 1;
  const excludeAnime = options?.excludeAnime !== false;
  const cacheKey = `${cleanQ.toLowerCase()}|p${page}|ex${excludeAnime ? 1 : 0}`;
  const mem = _searchCache.get(cacheKey);
  if (mem && Date.now() - mem.ts < SECTION_CACHE_TTL_MS) {
    return { items: mem.items, rawItems: mem.rawItems };
  }

  const res = await fetchLarozaPath(
    `/search.php?keywords=${encodeURIComponent(cleanQ)}&page=${page}`,
    options?.signal,
    6500,
  );
  if (!res) return { items: [], rawItems: [] };

  let raw = parseLarozaCategoryItems(res.html, res.base, "");
  if (excludeAnime) {
    raw = raw.filter(
      (it) =>
        !isAnimeExcludedSlug(it.section) &&
        !/^\s*(?:انمي|أنمي)\s+/i.test(it.title) &&
        !/مترجم\s+-\s+انمي/i.test(it.title),
    );
  }
  registerLarozaItems(raw);
  const items = raw.map(larozaItemToFilmSummary);
  _searchCache.set(cacheKey, { ts: Date.now(), items, rawItems: raw });
  return { items, rawItems: raw };
}

async function fetchLarozaPageFollowingRefresh(
  pageType: "video" | "play",
  vid: string,
  signal?: AbortSignal,
): Promise<{ base: string; html: string; vid: string } | null> {
  let currentVid = String(vid || "").trim();
  for (let hop = 0; hop < 3; hop += 1) {
    if (!currentVid || signal?.aborted) return null;
    const res = await fetchLarozaPath(`/${pageType}.php?vid=${encodeURIComponent(currentVid)}`, signal, 6500);
    if (!res) return null;
    const redirectVid = parseLarozaMetaRefreshVid(res.html);
    if (redirectVid && redirectVid !== currentVid && res.html.length < 3500) {
      currentVid = redirectVid;
      continue;
    }
    return { base: res.base, html: res.html, vid: currentVid };
  }
  return null;
}

export async function fetchLarozaDetailAndEpisodes(
  idOrVid: number | string,
  fallbackSummary?: Partial<FilmSummary>,
  signal?: AbortSignal,
): Promise<{
  detail: FilmDetail;
  resolvedVid: string;
  episodeVidMap: Record<number, string>;
}> {
  await ensureRegistryLoaded();
  let vid = "";
  let knownItem: LarozaCatalogItem | null = null;
  if (typeof idOrVid === "number" && idOrVid < 0) {
    const looked = await resolveSyntheticIdToVid(idOrVid);
    vid = looked.vid || "";
    knownItem = looked.item;
  } else if (typeof idOrVid === "string" && idOrVid.startsWith("-") && /^-\d+$/.test(idOrVid)) {
    const looked = await resolveSyntheticIdToVid(Number(idOrVid));
    vid = looked.vid || "";
    knownItem = looked.item;
  } else {
    vid = String(idOrVid || "").trim();
    knownItem = _vidToItem.get(vid) || null;
  }

  if (!vid) {
    throw new Error("عمل لاروزا غير موجود في السجل المؤقت — أعد فتحه من القائمة");
  }

  const cached = _showEpisodesByVid.get(vid);
  if (cached && cached.detail && Date.now() - cached.ts < DETAIL_CACHE_TTL_MS) {
    return { detail: cached.detail, resolvedVid: vid, episodeVidMap: cached.map };
  }

  const fetched = await fetchLarozaPageFollowingRefresh("video", vid, signal);
  if (!fetched) {
    throw new Error("تعذر الاتصال بمصدر لاروزا");
  }
  const resolvedVid = fetched.vid;
  const parsed = parseLarozaVideoDetail(fetched.html, resolvedVid, fetched.base);
  if (!parsed) {
    throw new Error("تعذر قراءة تفاصيل العمل");
  }

  const secMeta = knownItem?.section ? LAROZA_NOVA_FILM_SECTIONS[knownItem.section] : undefined;
  const looksSeries =
    Boolean(knownItem && !knownItem.isMovie) ||
    parsed.episodeNumber !== null ||
    Boolean(secMeta && secMeta.mediaType === "tv") ||
    /الحلقة|حلقة|مسلسل|كرتون/i.test(parsed.title);

  const epMap: Record<number, string> = {};
  const episodes: FilmEpisode[] = [];
  const seenEpNums = new Set<number>();

  if (looksSeries) {
    const allRelated: Array<{ vid: string; title: string; ep: number }> = [];
    const curEp = parsed.episodeNumber && parsed.episodeNumber > 0 && parsed.episodeNumber < 9999
      ? parsed.episodeNumber
      : 1;
    allRelated.push({ vid: resolvedVid, title: parsed.title, ep: curEp });

    for (const rel of parsed.related) {
      if (rel.seriesKey === parsed.seriesKey && rel.episodeNumber && rel.episodeNumber > 0) {
        allRelated.push({ vid: rel.vid, title: rel.title, ep: rel.episodeNumber });
      }
    }

    if (allRelated.length < 4 && parsed.seriesKey.length >= 2) {
      try {
        const sr = await searchLarozaCatalog(parsed.seriesKey, { page: 1, excludeAnime: true, signal });
        for (const it of sr.rawItems) {
          if (it.seriesKey === parsed.seriesKey || it.seriesKey.includes(parsed.seriesKey)) {
            const epn = it.episodeNumber && it.episodeNumber > 0 && it.episodeNumber < 9999 ? it.episodeNumber : null;
            if (epn !== null) {
              allRelated.push({ vid: it.vid, title: it.title, ep: epn });
            }
          }
        }
      } catch {}
    }

    allRelated.sort((a, b) => a.ep - b.ep);
    for (const entry of allRelated) {
      if (seenEpNums.has(entry.ep)) continue;
      seenEpNums.add(entry.ep);
      epMap[entry.ep] = entry.vid;
      episodes.push({
        id: `laroza-${entry.vid}`,
        seasonNumber: 1,
        episodeNumber: entry.ep,
        titleAr: `الحلقة ${entry.ep}`,
        titleEn: `Episode ${entry.ep}`,
        overview: "",
        runtimeMin: 40,
        stillUrl: parsed.poster || knownItem?.poster || null,
      });
    }
  } else {
    epMap[1] = resolvedVid;
  }

  const baseSummary = knownItem
    ? larozaItemToFilmSummary(knownItem)
    : normalizeFilmSummary({
        id: typeof idOrVid === "number" && idOrVid < 0 ? idOrVid : larozaVidToSyntheticId(resolvedVid),
        tmdbType: looksSeries ? "tv" : "movie",
        mediaType: looksSeries ? "series" : "movie",
        titleAr: parsed.cleanTitle || fallbackSummary?.titleAr || parsed.title,
        titleEn: parsed.cleanTitle || fallbackSummary?.titleEn || parsed.title,
        posterUrl: parsed.poster || fallbackSummary?.posterUrl || null,
        backdropUrl: parsed.poster || fallbackSummary?.backdropUrl || null,
        year: parsed.year || fallbackSummary?.year || 2025,
        audioLabel: "عربي / مترجم",
        categoryLabel: secMeta?.label || (looksSeries ? "مسلسلات عربية" : "أفلام عربية"),
      });

  const detail: FilmDetail = {
    ...baseSummary,
    tmdbType: looksSeries ? "tv" : "movie",
    mediaType: looksSeries ? "series" : "movie",
    kind: looksSeries ? "series" : "movie",
    titleAr: parsed.cleanTitle || baseSummary.titleAr,
    overviewAr: parsed.description || baseSummary.overviewAr || "متاح للمشاهدة المباشرة عبر سيرفرات متعددة.",
    posterUrl: parsed.poster || baseSummary.posterUrl,
    backdropUrl: parsed.poster || baseSummary.backdropUrl,
    runtimeMin: looksSeries ? 40 : 105,
    durationOrSeasons: looksSeries ? `${Math.max(1, episodes.length)} حلقات` : "فيلم كامل",
    statusLabel: looksSeries ? "مستمر / مكتمل" : "تم العرض",
    ageRating: "PG-13",
    director: "لاروزا TV",
    productionCompany: secMeta?.label || "Laroza",
    imdbId: null,
    trailerYoutubeKey: null,
    cast: [],
    seasons: looksSeries
      ? [
          {
            seasonNumber: 1,
            name: "الموسم 1",
            episodeCount: Math.max(1, episodes.length),
            posterUrl: parsed.poster || baseSummary.posterUrl,
          },
        ]
      : [],
    episodes,
    relations: [],
    recommendations: [],
  };

  _showEpisodesByVid.set(vid, {
    ts: Date.now(),
    map: epMap,
    episodes,
    detail,
  });
  if (resolvedVid !== vid) {
    _showEpisodesByVid.set(resolvedVid, {
      ts: Date.now(),
      map: epMap,
      episodes,
      detail,
    });
  }

  return { detail, resolvedVid, episodeVidMap: epMap };
}

async function resolveOneClassifiedServer(
  srv: LarozaClassifiedServer,
  activeBase: string,
  signal?: AbortSignal,
): Promise<FilmServerLink | null> {
  if (signal?.aborted) return null;
  const refererForPlay = `${activeBase}/`;

  if (srv.mode === "byse" || srv.mode === "voe" || srv.mode === "okru") {
    const ext = await extractDirectStreamOnPhone(
      {
        embedUrl: srv.embedUrl,
        referer: srv.mode === "okru" ? "https://ok.ru/" : refererForPlay,
        hostKind: srv.mode === "voe" ? "standard" : srv.mode,
      },
      signal,
      6500,
    );
    if (ext?.url) {
      return {
        id: `${srv.site}-${srv.embedUrl.slice(-14)}`,
        name: srv.label,
        label: srv.label,
        url: ext.url,
        directUrl: ext.url,
        site: srv.site,
        quality: "1080p",
        qualityTier: "FHD",
        kind: ext.type === "hls" ? "hls" : "direct",
        type: ext.type === "hls" ? "hls" : "direct",
        headers: ext.headers,
        isEmbed: false,
        clientSideOnly: true,
        recommended: srv.priority <= 4,
        note: "بث مباشر فائق السرعة",
      };
    }
    return null;
  }

  if (srv.mode === "vk") {
    const ext = await extractDirectStreamOnPhone(
      {
        embedUrl: srv.embedUrl,
        referer: "https://vk.com/",
        hostKind: "standard",
      },
      signal,
      5000,
    );
    if (ext?.url) {
      return {
        id: `${srv.site}-${srv.embedUrl.slice(-14)}`,
        name: srv.label,
        label: srv.label,
        url: ext.url,
        directUrl: ext.url,
        site: srv.site,
        quality: "720p",
        qualityTier: "HD",
        kind: ext.type === "hls" ? "hls" : "direct",
        type: ext.type === "hls" ? "hls" : "direct",
        headers: ext.headers,
        isEmbed: false,
        clientSideOnly: true,
        note: "رابط مباشر VK",
      };
    }
    return null;
  }

  // packer_hls | direct_mp4 | mixdrop_mp4
  const urlCandidates = buildPlayerUrlCandidates(srv.embedUrl);
  for (const candidateUrl of urlCandidates) {
    if (signal?.aborted) return null;
    const res = await fetchTextWithTimeout(
      candidateUrl,
      {
        "User-Agent": LAROZA_MOBILE_UA,
        Referer: refererForPlay,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      },
      5800,
      signal,
    );
    if (!res.ok) continue;
    const streams = extractMediaStreamsFromHostHtml(res.text, res.finalUrl || candidateUrl);
    if (streams.length > 0) {
      const best =
        streams.find((s) => s.type === "hls") ||
        streams.find((s) => s.type === "mp4") ||
        streams[0];
      return {
        id: `${srv.site}-${candidateUrl.slice(-14)}`,
        name: srv.label,
        label: srv.label,
        url: best.url,
        directUrl: best.url,
        site: srv.site,
        quality: "1080p",
        qualityTier: "FHD",
        kind: best.type === "hls" ? "hls" : "direct",
        type: best.type === "hls" ? "hls" : "direct",
        headers: best.headers,
        isEmbed: false,
        clientSideOnly: true,
        recommended: srv.priority <= 4,
        note: best.type === "hls" ? "بث مباشر HLS فائق السرعة" : "رابط فيديو مباشر MP4",
      };
    }
  }
  return null;
}

export async function resolveLarozaServersForVid(
  vid: string,
  options?: {
    onSource?: (srv: FilmServerLink) => void;
    forceRefresh?: boolean;
    signal?: AbortSignal;
  },
): Promise<FilmServerLink[]> {
  if (Platform.OS === "web" || !vid) return [];
  const cached = _vidSourcesCache.get(vid);
  if (!options?.forceRefresh && cached && Date.now() - cached.ts < SOURCES_CACHE_TTL_MS) {
    cached.items.forEach((s) => options?.onSource?.(s));
    return cached.items;
  }

  const playRes = await fetchLarozaPageFollowingRefresh("play", vid, options?.signal);
  if (!playRes) return [];

  let servers = parseLarozaPlayServers(playRes.html, playRes.base);
  if (servers.length === 0) {
    const videoRes = await fetchLarozaPageFollowingRefresh("video", playRes.vid, options?.signal);
    if (videoRes) {
      const det = parseLarozaVideoDetail(videoRes.html, videoRes.vid, videoRes.base);
      if (det?.embedUrl) {
        servers = parseLarozaPlayServers(`<iframe src="${det.embedUrl}"></iframe>`, videoRes.base);
      }
    }
  }
  if (servers.length === 0) return [];

  const collected: FilmServerLink[] = [];
  const seenUrls = new Set<string>();
  const topServers = servers.slice(0, 14);

  await Promise.allSettled(
    topServers.map(async (srv) => {
      if (options?.signal?.aborted) return;
      const item = await resolveOneClassifiedServer(srv, playRes.base, options?.signal);
      if (item && !options?.signal?.aborted) {
        const dedupeKey = item.directUrl || item.url;
        if (dedupeKey && !seenUrls.has(dedupeKey)) {
          seenUrls.add(dedupeKey);
          collected.push(item);
          options?.onSource?.(item);
        }
      }
    }),
  );

  if (collected.length > 0) {
    _vidSourcesCache.set(vid, { ts: Date.now(), items: collected });
  }
  return collected;
}

export async function resolveLarozaOnPhoneForTarget(params: {
  tmdbId?: number | string | null;
  larozaVid?: string | null;
  tmdbType: TmdbMediaType;
  titleAr?: string;
  titleEn?: string;
  title?: string;
  year?: number | string | null;
  season?: number;
  episode?: number;
  excludeAnime?: boolean;
  forceRefresh?: boolean;
  onSource: (srv: FilmServerLink) => void;
  signal?: AbortSignal;
}): Promise<number> {
  if (Platform.OS === "web") return 0;

  let targetVid = String(params.larozaVid || "").trim();
  const synNum = Number(params.tmdbId || 0);

  if (!targetVid && synNum <= -100_000_000) {
    const resolved = await resolveSyntheticIdToVid(synNum);
    targetVid = resolved.vid || "";
  }

  if (targetVid) {
    const ep = Math.max(1, Number(params.episode || 1));
    if (params.tmdbType === "tv") {
      const mem = _showEpisodesByVid.get(targetVid);
      if (mem?.map?.[ep]) {
        targetVid = mem.map[ep];
      } else {
        try {
          const det = await fetchLarozaDetailAndEpisodes(targetVid, undefined, params.signal);
          targetVid = det.episodeVidMap[ep] || det.resolvedVid || targetVid;
        } catch {}
      }
    }
    const items = await resolveLarozaServersForVid(targetVid, {
      onSource: params.onSource,
      forceRefresh: params.forceRefresh,
      signal: params.signal,
    });
    return items.length;
  }

  const matchKey = `${params.tmdbType}|${buildLarozaSeriesKey(params.titleAr || params.title || "")}|${buildLarozaSeriesKey(params.titleEn || "")}|${params.year || ""}`;
  let matchedVid: string | null = null;
  const cachedMatch = _tmdbMatchCache.get(matchKey);
  if (!params.forceRefresh && cachedMatch && Date.now() - cachedMatch.ts < MATCH_CACHE_TTL_MS) {
    matchedVid = cachedMatch.vid;
  } else {
    const queries = Array.from(
      new Set(
        [params.titleAr, params.title, params.titleEn]
          .map((q) => String(q || "").trim())
          .filter((q) => q.length >= 2),
      ),
    ).slice(0, 2);

    for (const q of queries) {
      if (params.signal?.aborted) break;
      const sr = await searchLarozaCatalog(q, {
        page: 1,
        excludeAnime: params.excludeAnime !== false,
        signal: params.signal,
      });
      const hit = matchLarozaSearchCandidate(sr.rawItems, {
        tmdbType: params.tmdbType,
        titleAr: params.titleAr,
        titleEn: params.titleEn,
        title: params.title,
        year: params.year,
        episode: params.episode || 1,
      });
      if (hit?.vid) {
        matchedVid = hit.vid;
        break;
      }
    }
    _tmdbMatchCache.set(matchKey, { ts: Date.now(), vid: matchedVid });
  }

  if (!matchedVid) return 0;

  if (params.tmdbType === "tv") {
    const ep = Math.max(1, Number(params.episode || 1));
    try {
      const det = await fetchLarozaDetailAndEpisodes(matchedVid, undefined, params.signal);
      matchedVid = det.episodeVidMap[ep] || det.resolvedVid || matchedVid;
    } catch {}
  }

  const items = await resolveLarozaServersForVid(matchedVid, {
    onSource: params.onSource,
    forceRefresh: params.forceRefresh,
    signal: params.signal,
  });
  return items.length;
}
