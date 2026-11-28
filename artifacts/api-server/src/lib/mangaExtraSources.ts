/**
 * Extra Arabic Manga & Manhwa Sources:
 *  1) Team X   (https://olympustaff.com)            -> id prefix: "tx--"
 *  2) MangaTuk (https://api.mangatuk.com/api)       -> id prefix: "mt--"
 *
 * Future planned source (saved per user request):
 *  - Dilar (https://dilar.tube): 9,407+ Arabic works.
 *    Catalog/search/chapters JSON endpoints are open (/api/series, /api/rankings,
 *    /api/series/:id/chapters), while /api/chapters/:releaseId returns HTTP 426
 *    (DH_REQUIRED with x-dh-pub Diffie-Hellman encrypted session).
 *    To be added later via DH handshake or hidden mobile WebView.
 */

import { logger } from "./logger.js";
import {
  TEAMX_BASE,
  MANGATUK_API_BASE,
  MANGATUK_SITE_BASE,
  isSafeProxyImageUrl,
  isValidHttpUrl,
  sanitizeSlugSegment,
  isAdultOrBlockedManga,
  extractArabicTitleFromAssociatedNames,
  mapMangaTukStatus,
  mapMangaTukType,
  stripHtmlTags,
  parseTeamXSeriesCards,
  parseTeamXSearchCards,
  parseTeamXLatestBoxes,
  parseTeamXChapterCardsFromHtml,
  parseTeamXDetailPage,
  parseTeamXChapterImages,
  normalizeMangaTukCatalogItem,
  normalizeMangaTukChapters,
} from "./mangaExtraSourcesLogic.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}
const memCache = new Map<string, CacheEntry<any>>();

function getCached<T>(key: string): T | null {
  const entry = memCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memCache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T, ttlMs: number): void {
  if (memCache.size > 600) {
    const firstKey = memCache.keys().next().value;
    if (firstKey) memCache.delete(firstKey);
  }
  memCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

function getPublicBase(): string {
  const appDomain = process.env.APP_DOMAIN || "animenovaa.duckdns.org";
  return appDomain.startsWith("http") ? appDomain.replace(/\/+$/, "") : `https://${appDomain}`;
}

function proxyImageUrl(rawUrl: string): string {
  return `${getPublicBase()}/api/manga/image-proxy?url=${encodeURIComponent(rawUrl)}`;
}

export type TranslateTitlesFn = (titles: string[]) => Promise<Map<string, string>>;
export type ResolveExtrasFn = (opts: {
  titles: string[];
  description: string;
  poster: string;
  slug: string;
  source: "manga" | "manhwa";
  arabicTitle: string;
  englishTitle: string;
}) => Promise<{ characters: any[]; trailer: any }>;

export interface MangaLatestUpdateItemShape {
  id: string;
  slug: string;
  source: "manga" | "manhwa";
  typeLabel: string;
  title: string;
  arabicTitle: string;
  englishTitle: string;
  poster: string;
  description: string;
  latestChapter: number | null;
  latestChapterSlug: string;
  latestChapterLabel: string;
  updatedAt: string | null;
  scoreText: string;
  statusAr: string;
  genres: string[];
}

async function applyArabicTitles(items: any[], translateTitles?: TranslateTitlesFn): Promise<void> {
  if (!translateTitles || items.length === 0) {
    for (const it of items) {
      if (!it.arabicTitle) it.arabicTitle = it.title || it.englishTitle || "";
    }
    return;
  }
  const need = items
    .filter((it) => !it.arabicTitle || !/[\u0600-\u06FF]/.test(String(it.arabicTitle)))
    .map((it) => String(it.englishTitle || it.title || "").trim())
    .filter(Boolean);
  if (need.length === 0) return;

  const trMap = await translateTitles(need).catch(() => new Map<string, string>());
  for (const it of items) {
    if (it.arabicTitle && /[\u0600-\u06FF]/.test(String(it.arabicTitle))) continue;
    const en = String(it.englishTitle || it.title || "").trim();
    const ar = trMap.get(en) || en;
    it.arabicTitle = ar;
    it.title = ar;
  }
}

// ── Team X (olympustaff.com) ─────────────────────────────────────────────────

async function fetchTeamXHtml(url: string, timeoutMs = 12000): Promise<string> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      Referer: `${TEAMX_BASE}/`,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`TeamX HTTP ${res.status} for ${url}`);
  }
  return await res.text();
}

function mapStatusToTeamXParam(status?: string): string {
  const s = String(status || "").toUpperCase();
  if (s === "RELEASING" || s === "ONGOING") return "مستمرة";
  if (s === "FINISHED" || s === "COMPLETED") return "مكتمل";
  if (s === "HIATUS") return "متوقف";
  return "";
}

export async function fetchTeamXCatalog(
  opts: { source: "manga" | "manhwa"; page: number; status?: string; search?: string },
  translateTitles?: TranslateTitlesFn,
): Promise<{ items: any[]; hasNextPage: boolean }> {
  const { source, page, status, search } = opts;
  const cacheKey = `tx:cat:${source}:${page}:${status || ""}:${search || ""}`;
  const cached = getCached<{ items: any[]; hasNextPage: boolean }>(cacheKey);
  if (cached) return cached;

  try {
    if (search && search.trim().length > 0) {
      if (page > 1) return { items: [], hasNextPage: false };
      const html = await fetchTeamXHtml(
        `${TEAMX_BASE}/search?keyword=${encodeURIComponent(search.trim())}`,
        10000,
      );
      const items = parseTeamXSearchCards(html, source);
      await applyArabicTitles(items, translateTitles);
      const res = { items, hasNextPage: false };
      setCached(cacheKey, res, 10 * 60 * 1000);
      return res;
    }

    const statusParam = mapStatusToTeamXParam(status);
    const buildUrl = (typeStr: string) => {
      const params = new URLSearchParams({ page: String(page), type: typeStr });
      if (statusParam) params.set("status", statusParam);
      return `${TEAMX_BASE}/series?${params.toString()}`;
    };

    if (source === "manga") {
      const html = await fetchTeamXHtml(buildUrl("مانجا ياباني"), 11000);
      const parsed = parseTeamXSeriesCards(html, "manga");
      await applyArabicTitles(parsed.items, translateTitles);
      setCached(cacheKey, parsed, 15 * 60 * 1000);
      return parsed;
    }

    // Manhwa tab combines Korean manhwa + Chinese manhua from Team X
    const [krRes, cnRes] = await Promise.allSettled([
      fetchTeamXHtml(buildUrl("مانهوا كورية"), 11000),
      fetchTeamXHtml(buildUrl("مانها صيني"), 11000),
    ]);
    const krParsed = krRes.status === "fulfilled" ? parseTeamXSeriesCards(krRes.value, "manhwa") : { items: [], hasNextPage: false };
    const cnParsed = cnRes.status === "fulfilled" ? parseTeamXSeriesCards(cnRes.value, "manhwa") : { items: [], hasNextPage: false };

    const combined: any[] = [];
    const seen = new Set<string>();
    const maxLen = Math.max(krParsed.items.length, cnParsed.items.length);
    for (let i = 0; i < maxLen; i++) {
      for (const list of [krParsed.items, cnParsed.items]) {
        const it = list[i];
        if (it && !seen.has(it.id)) {
          seen.add(it.id);
          combined.push(it);
        }
      }
    }

    await applyArabicTitles(combined, translateTitles);
    const result = {
      items: combined,
      hasNextPage: krParsed.hasNextPage || cnParsed.hasNextPage,
    };
    setCached(cacheKey, result, 15 * 60 * 1000);
    return result;
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err), source, page }, "[manga:teamx] catalog fetch failed");
    return { items: [], hasNextPage: false };
  }
}

export async function fetchTeamXDetail(
  rawId: string,
  helpers?: { translateTitles?: TranslateTitlesFn; resolveExtras?: ResolveExtrasFn },
): Promise<any> {
  const slug = sanitizeSlugSegment(rawId.replace(/^tx--/, ""));
  if (!slug) throw new Error("Invalid Team X series slug");

  const cacheKey = `tx:detail:v1:${slug}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return cached;

  const firstHtml = await fetchTeamXHtml(`${TEAMX_BASE}/series/${encodeURIComponent(slug)}`, 12000);
  const parsed = parseTeamXDetailPage(firstHtml, slug);

  if (isAdultOrBlockedManga({ title: parsed.rawTitle, genres: parsed.genres })) {
    throw new Error("Series unavailable");
  }

  let allChapters = [...parsed.chapters];
  const maxPagesToFetch = Math.min(parsed.lastPage || 1, 12);
  if (maxPagesToFetch > 1) {
    const pageNums = Array.from({ length: maxPagesToFetch - 1 }, (_, i) => i + 2);
    // Fetch extra chapter pages in parallel batches of 4
    for (let i = 0; i < pageNums.length; i += 4) {
      const batch = pageNums.slice(i, i + 4);
      const htmls = await Promise.all(
        batch.map((p) =>
          fetchTeamXHtml(`${TEAMX_BASE}/series/${encodeURIComponent(slug)}?page=${p}`, 10000).catch(() => ""),
        ),
      );
      for (const h of htmls) {
        if (!h) continue;
        const pageParsed = parseTeamXChapterCardsFromHtml(h, slug);
        allChapters.push(...pageParsed.chapters);
      }
    }
  }

  // Dedupe & sort chapters ascending
  const chSeen = new Set<string>();
  const chapters = allChapters
    .filter((c) => {
      if (!c.slug || chSeen.has(c.slug)) return false;
      chSeen.add(c.slug);
      return true;
    })
    .sort((a, b) => a.number - b.number);

  const hasArabic = /[\u0600-\u06FF]/.test(parsed.rawTitle);
  const englishTitle = parsed.rawTitle;
  let arabicTitle = hasArabic ? parsed.rawTitle : "";
  if (!arabicTitle && helpers?.translateTitles) {
    const trMap = await helpers.translateTitles([englishTitle]).catch(() => new Map<string, string>());
    arabicTitle = trMap.get(englishTitle) || englishTitle;
  }
  const title = arabicTitle || englishTitle;

  const extras = helpers?.resolveExtras
    ? await helpers
        .resolveExtras({
          titles: [englishTitle, slug.replace(/-/g, " ")],
          description: parsed.description,
          poster: parsed.poster,
          slug,
          source: parsed.source,
          arabicTitle: title,
          englishTitle,
        })
        .catch(() => ({ characters: [], trailer: null }))
    : { characters: [], trailer: null };

  const detail = {
    id: `tx--${slug}`,
    slug,
    source: parsed.source,
    provider: "teamx",
    title,
    arabicTitle: title,
    englishTitle,
    description: parsed.description,
    poster: parsed.poster,
    coverImage: { extraLarge: parsed.poster, large: parsed.poster },
    bannerImage: parsed.poster,
    status: parsed.status,
    statusAr: parsed.statusAr,
    averageScore: 86,
    scoreText: "8.6",
    genres: parsed.genres,
    author: parsed.author,
    countryOfOrigin: parsed.countryOfOrigin,
    typeLabel: parsed.typeLabel,
    trailer: extras.trailer,
    trailerYT: extras.trailer?.id || null,
    characters: extras.characters,
    chaptersCount: chapters.length,
    chapters,
    chaptersList: chapters,
  };

  setCached(cacheKey, detail, 20 * 60 * 1000);
  return detail;
}

export async function fetchTeamXChapterPages(rawId: string, rawChapter: string): Promise<any> {
  const slug = sanitizeSlugSegment(rawId.replace(/^tx--/, ""));
  const chapterSlug = sanitizeSlugSegment(rawChapter);
  if (!slug || !chapterSlug) {
    throw new Error("Invalid Team X chapter parameters");
  }

  const cacheKey = `tx:pages:v1:${slug}:${chapterSlug}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return cached;

  const html = await fetchTeamXHtml(
    `${TEAMX_BASE}/series/${encodeURIComponent(slug)}/${encodeURIComponent(chapterSlug)}`,
    14000,
  );
  const rawUrls = parseTeamXChapterImages(html);
  if (rawUrls.length === 0) {
    throw new Error(`تعذر العثور على صور الفصل ${chapterSlug} على Team X`);
  }

  const pages = rawUrls.map((u, idx) => ({
    index: idx + 1,
    url: proxyImageUrl(u),
    rawUrl: u,
  }));

  const result = {
    id: `tx--${slug}`,
    mangaId: `tx--${slug}`,
    slug,
    chapter: chapterSlug,
    chapterId: chapterSlug,
    source: "manhwa",
    provider: "teamx",
    contentType: "images",
    pagesCount: pages.length,
    pages,
  };

  setCached(cacheKey, result, 30 * 60 * 1000);
  return result;
}

export async function fetchTeamXLatestUpdates(
  translateTitles?: TranslateTitlesFn,
): Promise<MangaLatestUpdateItemShape[]> {
  const cacheKey = "tx:latest:v1";
  const cached = getCached<MangaLatestUpdateItemShape[]>(cacheKey);
  if (cached) return cached;

  try {
    const html = await fetchTeamXHtml(`${TEAMX_BASE}/`, 11000);
    const parsed = parseTeamXLatestBoxes(html).slice(0, 18);
    await applyArabicTitles(parsed, translateTitles);
    setCached(cacheKey, parsed, 4 * 60 * 1000);
    return parsed;
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err) }, "[manga:teamx] latest fetch failed");
    return [];
  }
}

// ── MangaTuk (api.mangatuk.com) ──────────────────────────────────────────────

async function fetchMangaTukJson<T = any>(endpointPath: string, timeoutMs = 11000): Promise<T> {
  const url = `${MANGATUK_API_BASE}${endpointPath}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      Referer: `${MANGATUK_SITE_BASE}/`,
      Origin: MANGATUK_SITE_BASE,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`MangaTuk HTTP ${res.status} for ${endpointPath}`);
  }
  return (await res.json()) as T;
}

function mapStatusToMangaTukParam(status?: string): string {
  const s = String(status || "").toUpperCase();
  if (s === "RELEASING" || s === "ONGOING") return "ongoing";
  if (s === "FINISHED" || s === "COMPLETED") return "completed";
  if (s === "HIATUS") return "hiatus";
  return "";
}

export async function fetchMangaTukCatalog(
  opts: { source: "manga" | "manhwa"; page: number; status?: string; search?: string },
  translateTitles?: TranslateTitlesFn,
): Promise<{ items: any[]; hasNextPage: boolean }> {
  const { source, page, status, search } = opts;
  const cacheKey = `mt:cat:${source}:${page}:${status || ""}:${search || ""}`;
  const cached = getCached<{ items: any[]; hasNextPage: boolean }>(cacheKey);
  if (cached) return cached;

  try {
    // MangaTuk does not filter `type` server-side; request a larger slice for `manga`
    const limit = source === "manga" ? 60 : 40;
    const offset = (page - 1) * limit;
    const params = new URLSearchParams({
      sort: search ? "popular" : "popular",
      limit: String(limit),
      offset: String(offset),
    });
    if (search && search.trim()) params.set("q", search.trim());
    const mtStatus = mapStatusToMangaTukParam(status);
    if (mtStatus) params.set("status", mtStatus);

    const payload = await fetchMangaTukJson<{ data?: any[]; total?: number }>(
      `/catalog/search?${params.toString()}`,
      11000,
    );
    const rawRows = Array.isArray(payload?.data) ? payload.data : [];
    const total = Number(payload?.total || 0);

    const normalized = rawRows
      .map(normalizeMangaTukCatalogItem)
      .filter((it): it is NonNullable<typeof it> => Boolean(it) && it.source === source);

    await applyArabicTitles(normalized, translateTitles);
    const result = {
      items: normalized,
      hasNextPage: offset + rawRows.length < total && rawRows.length > 0,
    };
    setCached(cacheKey, result, 15 * 60 * 1000);
    return result;
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err), source, page }, "[manga:mangatuk] catalog fetch failed");
    return { items: [], hasNextPage: false };
  }
}

export async function fetchMangaTukDetail(
  rawId: string,
  helpers?: { translateTitles?: TranslateTitlesFn; resolveExtras?: ResolveExtrasFn },
): Promise<any> {
  const seriesId = sanitizeSlugSegment(rawId.replace(/^mt--/, ""));
  if (!seriesId) throw new Error("Invalid MangaTuk series ID");

  const cacheKey = `mt:detail:v1:${seriesId}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return cached;

  let dto: any = null;
  try {
    dto = await fetchMangaTukJson<any>(`/catalog/series/${encodeURIComponent(seriesId)}`, 12000);
  } catch {
    dto = await fetchMangaTukJson<any>(`/catalog/series/by-slug/${encodeURIComponent(seriesId)}`, 12000);
  }

  if (!dto || !dto.id) {
    throw new Error(`Series not found on MangaTuk: ${seriesId}`);
  }
  if (isAdultOrBlockedManga(dto)) {
    throw new Error("Series unavailable");
  }

  const typeInfo = mapMangaTukType(dto.type);
  const statusInfo = mapMangaTukStatus(dto.status);
  const englishTitle = String(dto.title || dto.slug || seriesId).trim();
  let arabicTitle = extractArabicTitleFromAssociatedNames(dto.associatedNames, englishTitle);
  if (!arabicTitle && helpers?.translateTitles) {
    const trMap = await helpers.translateTitles([englishTitle]).catch(() => new Map<string, string>());
    arabicTitle = trMap.get(englishTitle) || englishTitle;
  }
  const title = arabicTitle || englishTitle;

  const poster = isValidHttpUrl(dto.coverImage) ? String(dto.coverImage).trim() : "";
  const description = stripHtmlTags(dto.description || "");
  const ratingVal = Number(dto.ratingAvg || 0);
  const scoreText = ratingVal > 0 ? ratingVal.toFixed(1) : "8.6";
  const averageScore = ratingVal > 0 ? Math.round(ratingVal * 10) : 86;

  const genres: string[] = Array.isArray(dto.genreNames)
    ? dto.genreNames.map((g: any) => String(g || "").trim()).filter(Boolean)
    : Array.isArray(dto.genres)
      ? dto.genres.map((g: any) => String(typeof g === "string" ? g : g?.name || "").trim()).filter(Boolean)
      : [];

  const chapters = normalizeMangaTukChapters(dto.chapters || [], dto.slug);
  const altLines = String(dto.associatedNames || "")
    .split(/[\r\n،,|/]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const extras = helpers?.resolveExtras
    ? await helpers
        .resolveExtras({
          titles: [englishTitle, ...altLines],
          description,
          poster,
          slug: String(dto.slug || seriesId),
          source: typeInfo.source,
          arabicTitle: title,
          englishTitle,
        })
        .catch(() => ({ characters: [], trailer: null }))
    : { characters: [], trailer: null };

  const detail = {
    id: `mt--${dto.id}`,
    slug: String(dto.id),
    source: typeInfo.source,
    provider: "mangatuk",
    title,
    arabicTitle: title,
    englishTitle,
    description,
    poster,
    coverImage: { extraLarge: poster, large: poster },
    bannerImage: poster,
    status: statusInfo.status,
    statusAr: statusInfo.statusAr,
    averageScore,
    scoreText,
    genres,
    author: String(dto.author || ""),
    countryOfOrigin: typeInfo.countryOfOrigin,
    typeLabel: typeInfo.typeLabel,
    trailer: extras.trailer,
    trailerYT: extras.trailer?.id || null,
    characters: extras.characters,
    chaptersCount: chapters.length,
    chapters,
    chaptersList: chapters,
  };

  setCached(cacheKey, detail, 20 * 60 * 1000);
  return detail;
}

export async function fetchMangaTukChapterPages(rawId: string, rawChapter: string): Promise<any> {
  const seriesId = sanitizeSlugSegment(rawId.replace(/^mt--/, ""));
  const chapterKey = sanitizeSlugSegment(rawChapter);
  if (!seriesId || !chapterKey) {
    throw new Error("Invalid MangaTuk chapter parameters");
  }

  const cacheKey = `mt:pages:v1:${seriesId}:${chapterKey}`;
  const cached = getCached<any>(cacheKey);
  if (cached) return cached;

  let resolvedChapterId = chapterKey;
  let pagesData: any[] | null = null;

  try {
    const raw = await fetchMangaTukJson<any>(`/catalog/chapters/${encodeURIComponent(resolvedChapterId)}/pages`, 13000);
    if (Array.isArray(raw) && raw.length > 0) {
      pagesData = raw;
    } else if (Array.isArray(raw?.pages) && raw.pages.length > 0) {
      pagesData = raw.pages;
    }
  } catch {
    pagesData = null;
  }

  // Fallback: if caller passed chapter number or chapter slug instead of MangaTuk chapter ID
  if (!pagesData) {
    const detail = await fetchMangaTukDetail(seriesId).catch(() => null);
    const chList: any[] = Array.isArray(detail?.chapters) ? detail.chapters : [];
    const targetNum = parseFloat(chapterKey);
    const found = chList.find(
      (c) =>
        String(c.id) === chapterKey ||
        String(c.slug) === chapterKey ||
        String(c.chapterSlug) === chapterKey ||
        String(c.numberStr) === chapterKey ||
        (Number.isFinite(targetNum) && Number(c.number) === targetNum),
    );
    if (found?.id && found.id !== resolvedChapterId) {
      resolvedChapterId = String(found.id);
      const raw = await fetchMangaTukJson<any>(`/catalog/chapters/${encodeURIComponent(resolvedChapterId)}/pages`, 13000);
      if (Array.isArray(raw)) pagesData = raw;
      else if (Array.isArray(raw?.pages)) pagesData = raw.pages;
    }
  }

  if (!pagesData || pagesData.length === 0) {
    throw new Error(`تعذر العثور على صور الفصل ${chapterKey} على MangaTuk`);
  }

  const sorted = [...pagesData].sort((a, b) => Number(a?.number ?? 0) - Number(b?.number ?? 0));
  const pages = sorted
    .map((p) => String(p?.imageUrl || p?.url || "").trim())
    .filter((u) => isSafeProxyImageUrl(u))
    .map((u, idx) => ({
      index: idx + 1,
      url: proxyImageUrl(u),
      rawUrl: u,
    }));

  if (pages.length === 0) {
    throw new Error(`لا توجد صور صالحة للفصل ${chapterKey} على MangaTuk`);
  }

  const result = {
    id: `mt--${seriesId}`,
    mangaId: `mt--${seriesId}`,
    slug: seriesId,
    chapter: resolvedChapterId,
    chapterId: resolvedChapterId,
    source: "manhwa",
    provider: "mangatuk",
    contentType: "images",
    pagesCount: pages.length,
    pages,
  };

  setCached(cacheKey, result, 30 * 60 * 1000);
  return result;
}

export async function fetchMangaTukLatestUpdates(
  translateTitles?: TranslateTitlesFn,
): Promise<MangaLatestUpdateItemShape[]> {
  const cacheKey = "mt:latest:v1";
  const cached = getCached<MangaLatestUpdateItemShape[]>(cacheKey);
  if (cached) return cached;

  try {
    const payload = await fetchMangaTukJson<{ data?: any[] }>(
      `/catalog/search?sort=latest_updates&limit=36&offset=0`,
      11000,
    );
    const rawRows = Array.isArray(payload?.data) ? payload.data : [];
    const items: MangaLatestUpdateItemShape[] = [];

    for (const row of rawRows) {
      const norm = normalizeMangaTukCatalogItem(row);
      if (!norm || typeof norm.latestChapter !== "number" || norm.latestChapter <= 0) continue;
      items.push({
        id: norm.id,
        slug: norm.slug,
        source: norm.source,
        typeLabel: norm.typeLabel,
        title: norm.title,
        arabicTitle: norm.arabicTitle,
        englishTitle: norm.englishTitle,
        poster: norm.poster,
        description: norm.description || "",
        latestChapter: norm.latestChapter,
        latestChapterSlug: norm.latestChapterSlug || "",
        latestChapterLabel: `الفصل ${norm.latestChapter}`,
        updatedAt: norm.updatedAt,
        scoreText: norm.scoreText,
        statusAr: norm.statusAr,
        genres: norm.genres || [],
      });
    }

    await applyArabicTitles(items, translateTitles);
    const top = items.slice(0, 20);
    setCached(cacheKey, top, 4 * 60 * 1000);
    return top;
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err) }, "[manga:mangatuk] latest fetch failed");
    return [];
  }
}
