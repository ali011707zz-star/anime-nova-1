import { Router } from "express";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  resolveSearchAlias,
  stripGenericSearchWords,
  normalizeSearchText,
  isRelevantSearchResult,
  type SearchAliasEntry,
} from "../lib/searchAliases.mjs";

/**
 * Unified search aggregation for Anime Nova.
 * GET /api/search/unified?q=&tab=all|anime|dubbed|donghua|manga
 *
 * Reuses the existing per-section search endpoints over loopback, in
 * parallel, each with its own timeout so a slow source (manga/spacetoon)
 * never blocks the fast ones. Results are classified with a badge key and
 * carry the exact route the client should open. Short in-memory cache
 * protects the server from repeated identical queries.
 */

const router = Router();

type Badge =
  | "subbed" | "donghua" | "dubbed" | "cartoon"
  | "spacetoon" | "animation" | "manga" | "manhwa";
type Section = "anime" | "dubbed" | "donghua" | "manga";

interface UnifiedItem {
  key: string;
  section: Section;
  badge: Badge;
  title: string;
  titleAr?: string;
  year?: string;
  poster?: string;
  score?: number;
  route: { pathname: string; params: Record<string, string> };
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map<string, { ts: number; payload: any }>();

function internalBase(): string {
  const port = Number(process.env.PORT || 5000) || 5000;
  return `http://127.0.0.1:${port}/api`;
}

// Per-request health: any loopback source that times out, errors, or
// answers from a degraded fallback marks the whole payload uncacheable,
// so a transient failure can never be stored as an empty result.
interface SearchHealth {
  degraded: boolean;
  shared: Map<string, Promise<any>>;
}
const healthStore = new AsyncLocalStorage<SearchHealth>();
function markDegraded(): void {
  const h = healthStore.getStore();
  if (h) h.degraded = true;
}
function sharedPromise<T>(key: string, make: () => Promise<T>): Promise<T> {
  const h = healthStore.getStore();
  if (!h) return make();
  const hit = h.shared.get(key);
  if (hit) return hit as Promise<T>;
  const promise = make();
  h.shared.set(key, promise);
  return promise;
}

async function fetchJson(path: string, timeoutMs: number, init?: RequestInit): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${internalBase()}${path}`, {
      ...init,
      // Loopback aggregation must not drain the public rate-limit bucket.
      headers: { "x-internal": "1", ...(init?.headers as Record<string, string> | undefined) },
      signal: ctrl.signal,
    });
    if (!res.ok) { markDegraded(); return null; }
    if (res.headers.get("x-search-degraded") === "1") markDegraded();
    return await res.json();
  } catch {
    markDegraded();
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const hasArabic = (s: string) => /[\u0600-\u06FF]/.test(s);

async function arabicTitleIds(q: string): Promise<number[]> {
  if (!hasArabic(q)) return [];
  // Anime + donghua share one lookup per request instead of asking twice.
  return sharedPromise(`title-ar:${q}`, () => arabicTitleIdsOnce(q));
}

async function arabicTitleIdsOnce(q: string): Promise<number[]> {
  const data = await fetchJson(`/anime/title-ar/search?q=${encodeURIComponent(q)}`, 3000);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .map((i: any) => Number(i.id))
    .filter((id: number) => Number.isSafeInteger(id) && id > 0)
    .slice(0, 30);
}

async function translateToEnglish(q: string): Promise<string> {
  if (!hasArabic(q)) return q;
  return sharedPromise(`translate:${q}`, () => translateToEnglishOnce(q));
}

async function translateToEnglishOnce(q: string): Promise<string> {
  const data = await fetchJson(
    `/anime/translate?text=${encodeURIComponent(q)}&from=ar&to=en&kind=search`,
    3500,
  );
  const t = String(data?.translated || "").trim();
  return t && !hasArabic(t) ? t : q;
}

const ANILIST_FIELDS =
  "id countryOfOrigin title { romaji english native } coverImage { large extraLarge } averageScore format startDate { year } genres";

async function anilistMedia(body: object, timeoutMs = 9000): Promise<any[]> {
  const data = await fetchJson("/anilist", timeoutMs, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const media = data?.data?.Page?.media;
  return Array.isArray(media) ? media : [];
}

function animeItem(m: any, section: Section, badge: Badge): UnifiedItem | null {
  const title = m?.title?.english || m?.title?.romaji || m?.title?.native || "";
  const poster = m?.coverImage?.large || m?.coverImage?.extraLarge || "";
  if (!m?.id || !title || !poster) return null;
  if ((m.genres || []).some((g: string) => g === "Hentai" || g === "Ecchi")) return null;
  const src = m.idSource === "mal" || m.idSource === "kitsu" ? String(m.idSource) : "";
  return {
    key: `${badge}:${src ? `${src}:` : ""}${m.id}`,
    section,
    badge,
    title,
    titleAr: m.title_ar || undefined,
    year: m.startDate?.year ? String(m.startDate.year) : undefined,
    poster,
    score: m.averageScore ? m.averageScore / 10 : undefined,
    route: {
      pathname: "/anime/[id]",
      params: {
        id: String(m.id),
        title: m.title?.romaji || "",
        english: m.title?.english || "",
        // MAL/Kitsu fallback IDs live in another namespace; the detail
        // screen must resolve them via meta-by-id, never as AniList IDs.
        ...(src ? { src } : {}),
      },
    },
  };
}

async function searchAnime(q: string, limit: number, entry: SearchAliasEntry | null): Promise<UnifiedItem[]> {
  const ids = entry ? [] : await arabicTitleIds(q);
  let media: any[];
  let term = q;
  if (ids.length) {
    media = await anilistMedia({
      query: `query ($page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(id_in: [${ids.join(",")}], type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: [POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { page: 1, perPage: limit },
    });
  } else {
    term = entry ? String(entry.terms.anime || entry.canonical) : await translateToEnglish(q);
    media = await anilistMedia({
      query: `query ($search: String, $page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(search: $search, type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: [SEARCH_MATCH, POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { search: term, page: 1, perPage: limit },
    });
  }
  // Donghua has its own tab; keep the anime tab for non-CN works.
  // Relevance always applies to text search: a fallback that answers an
  // unmatched query with a popular list must not surface here. Exact
  // Arabic-title ID matches skip it (the ID itself is the match).
  return media
    .filter((m) => m.countryOfOrigin !== "CN")
    .filter((m) => ids.length > 0 || isRelevantSearchResult(term, entry, m.title?.romaji, m.title?.english, m.title?.native, m.title_ar))
    .map((m) => animeItem(m, "anime", "subbed"))
    .filter(Boolean) as UnifiedItem[];
}

async function searchDonghua(q: string, limit: number, entry: SearchAliasEntry | null): Promise<UnifiedItem[]> {
  const ids = entry ? [] : await arabicTitleIds(q);
  let media: any[];
  let term = q;
  if (ids.length) {
    media = await anilistMedia({
      query: `query ($page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(id_in: [${ids.join(",")}], type: ANIME, countryOfOrigin: "CN", isAdult: false, genre_not_in: ["Hentai"], sort: [POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { page: 1, perPage: limit },
    });
  } else {
    term = entry ? String(entry.terms.donghua || entry.canonical) : await translateToEnglish(q);
    media = await anilistMedia({
      query: `query ($search: String, $page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(search: $search, type: ANIME, countryOfOrigin: "CN", isAdult: false, genre_not_in: ["Hentai"], sort: [SEARCH_MATCH, POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { search: term, page: 1, perPage: limit },
    });
  }
  return media
    // CN only, enforced here too: Jikan/Kitsu fallbacks stamp JP on every
    // row, so their popular lists can never enter the donghua tab.
    .filter((m) => m.countryOfOrigin === "CN")
    .filter((m) => ids.length > 0 || isRelevantSearchResult(term, entry, m.title?.romaji, m.title?.english, m.title?.native, m.title_ar))
    .map((m) => animeItem(m, "donghua", "donghua"))
    .filter(Boolean) as UnifiedItem[];
}


const enc = encodeURIComponent;

async function searchDubbedAnime(q: string, limit: number): Promise<UnifiedItem[]> {
  const data = await fetchJson(`/dubbed/animezid/catalog?page=1&q=${enc(q)}`, 5000);
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.slice(0, limit).map((r: any): UnifiedItem => ({
    key: `dubbed:${r.slug}`,
    section: "dubbed",
    badge: "dubbed",
    title: r.title || "",
    year: r.year ? String(r.year) : undefined,
    poster: r.poster || "",
    route: {
      pathname: "/dubbed-anime/[slug]",
      params: { slug: String(r.slug || ""), title: r.title || "", poster: r.poster || "" },
    },
  })).filter((i: UnifiedItem) => i.title && i.route.params.slug);
}

async function searchAnimationDubbed(q: string, limit: number): Promise<UnifiedItem[]> {
  const data = await fetchJson(`/aw-dubbed/catalog?page=1&q=${enc(q)}`, 5000);
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.slice(0, limit).map((r: any): UnifiedItem => {
    const key = String(r.key || "");
    const seasons = JSON.stringify(
      Array.isArray(r.seasons) && r.seasons.length
        ? r.seasons
        : [{ label: "الحلقات", animeId: key }],
    );
    return {
      key: `animation:${key}`,
      section: "dubbed",
      badge: "animation",
      title: r.titleAr || r.title || "",
      titleAr: r.titleAr || undefined,
      year: r.year ? String(r.year) : undefined,
      poster: r.poster || "",
      route: {
        pathname: "/aw-dubbed/[key]",
        params: {
          key: enc(key),
          title: r.title || "",
          titleAr: r.titleAr || "",
          seasons: enc(seasons),
          poster: enc(r.poster || ""),
        },
      },
    };
  }).filter((i: UnifiedItem) => i.title && i.route.params.key);
}

async function searchSpacetoon(q: string, limit: number): Promise<UnifiedItem[]> {
  const data = await fetchJson(
    `/dubbed/carateen/catalog?page=1&limit=${Math.min(36, limit)}&provider=sp&q=${enc(q)}`,
    6000,
  );
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.slice(0, limit).map((r: any): UnifiedItem => ({
    key: `spacetoon:${r.id}`,
    section: "dubbed",
    badge: "spacetoon",
    title: r.title || "",
    year: r.year ? String(r.year) : undefined,
    poster: r.image || "",
    route: {
      pathname: "/dubbed/[id]",
      params: {
        id: `sp-${r.id}`,
        provider: "sp",
        showId: String(r.id),
        isMovie: r.isMovie ? "1" : "0",
        title: r.title || "",
        img: r.image || "",
      },
    },
  })).filter((i: UnifiedItem) => i.title && i.route.params.showId !== "undefined");
}

async function searchCartoon2(q: string, limit: number): Promise<UnifiedItem[]> {
  const data = await fetchJson(
    `/dubbed/sd2/catalog?page=1&limit=${Math.min(36, limit)}&type=all&q=${enc(q)}`,
    5000,
  );
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.slice(0, limit).map((r: any): UnifiedItem => ({
    key: `cartoon2:${r.mediaType}:${r.slug}`,
    section: "dubbed",
    badge: "cartoon",
    title: r.title || "",
    year: r.year ? String(r.year) : undefined,
    poster: r.image || "",
    route: {
      pathname: "/dubbed/[id]",
      params: {
        id: `sd2-${r.slug}`,
        provider: "sd2",
        showId: String(r.slug || ""),
        slug: String(r.slug || ""),
        isMovie: r.isMovie ? "1" : "0",
        title: r.title || "",
        img: r.image || "",
        languageLabel: r.languageLabel || "",
      },
    },
  })).filter((i: UnifiedItem) => i.title && i.route.params.slug);
}

async function searchCartoonLegacy(q: string, limit: number): Promise<UnifiedItem[]> {
  const data = await fetchJson(`/dubbed/search?q=${enc(q)}`, 5000);
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.slice(0, limit).map((r: any): UnifiedItem => ({
    key: `cartoon:${r.key || r.slug || r.title}`,
    section: "dubbed",
    badge: "cartoon",
    title: r.title || "",
    year: r.year ? String(r.year) : undefined,
    poster: r.poster || r.image || "",
    route: {
      pathname: "/dubbed/[id]",
      params: {
        id: enc(String(r.key || r.title || "")),
        title: r.title || "",
        seasons: JSON.stringify(Array.isArray(r.seasons) ? r.seasons : []),
        img: r.poster || r.image || "",
      },
    },
  })).filter((i: UnifiedItem) => i.title && i.route.params.id);
}

async function searchMangaSource(
  q: string,
  source: "manga" | "manhwa",
  limit: number,
  entry: SearchAliasEntry | null,
): Promise<UnifiedItem[]> {
  const term = entry ? String(entry.terms.manga || entry.canonical) : q;
  const data = await fetchJson(
    `/manga/catalog?source=${source}&page=1&search=${enc(term)}`,
    9000,
  );
  const allRows = Array.isArray(data?.items) ? data.items : [];
  // Some catalogs answer an unmatched Arabic search with their popular
  // list. Never surface rows with no title-token overlap with the query.
  const rows = allRows.filter((r: any) =>
    isRelevantSearchResult(q, entry, r.id, r.slug, r.arabicTitle, r.englishTitle, r.title?.romaji, r.title?.english, r.title?.native, typeof r.title === "string" ? r.title : ""),
  );
  return rows.slice(0, limit).map((r: any): UnifiedItem => {
    const arTitle = r.arabicTitle || r.title?.native || "";
    const enTitle = r.englishTitle || r.title?.english || r.title?.romaji || "";
    const poster = r.poster || r.cover || r.coverImage?.extraLarge || r.coverImage?.large || "";
    return {
      key: `${source}:${r.id}`,
      section: "manga",
      badge: source,
      title: arTitle || enTitle,
      titleAr: arTitle || undefined,
      year: r.year ? String(r.year) : (r.startDate?.year ? String(r.startDate.year) : undefined),
      poster,
      score: r.averageScore ? r.averageScore / 10 : undefined,
      route: {
        pathname: "/manga/[id]",
        params: {
          id: String(r.id || ""),
          ...(arTitle ? { title: arTitle } : {}),
          ...(enTitle ? { english: enTitle } : {}),
          ...(poster ? { cover: poster } : {}),
          ...(r.status ? { status: String(r.status) } : {}),
          source,
        },
      },
    };
  }).filter((i: UnifiedItem) => i.title && i.route.params.id);
}

// ── Laroza animation + cartoon3 index ────────────────────────────────
// These catalogs were never wired into unified search (134/313 animation
// titles and all of cartoon3 were unreachable). Keep a memory index of
// both full catalogs, warmed at startup and refreshed in the background
// every ~25 minutes; search itself is a local token match, no upstream
// call per query. Opening uses the exact route the section screens use.
interface LarozaIndexEntry { item: any; badge: Badge; haystack: string }
let larozaIndex: LarozaIndexEntry[] = [];
let larozaIndexTs = 0;
let larozaRefresh: Promise<void> | null = null;
const LAROZA_REFRESH_MS = 25 * 60 * 1000;

async function refreshLarozaIndex(): Promise<void> {
  if (larozaRefresh) return larozaRefresh;
  // Isolated health store: a background refresh failure must not mark
  // the request that happened to trigger it as degraded.
  larozaRefresh = healthStore.run({ degraded: false, shared: new Map() }, async () => {
    const tabs: [string, Badge][] = [["riyo_animation", "animation"], ["cartoon3", "cartoon"]];
    const settled = await Promise.allSettled(
      tabs.map(([tab]) => fetchJson(`/dubbed/laroza/catalog?tab=${tab}&filter=all`, 30000)),
    );
    const next: LarozaIndexEntry[] = [];
    settled.forEach((r, i) => {
      const items = r.status === "fulfilled" && Array.isArray(r.value?.items) ? r.value.items : [];
      for (const item of items) {
        if (!item?.vid) continue;
        next.push({
          item,
          badge: tabs[i][1],
          haystack: normalizeSearchText(
            [item.displayTitle, item.seriesTitle, item.title, item.seriesKey].filter(Boolean).join(" "),
          ),
        });
      }
    });
    // Never replace a good index with a failed/empty refresh.
    if (next.length > 0) {
      larozaIndex = next;
      larozaIndexTs = Date.now();
    }
  }).finally(() => { larozaRefresh = null; });
  return larozaRefresh;
}

async function searchLaroza(q: string, limit: number): Promise<UnifiedItem[]> {
  if (!larozaIndex.length) {
    // Cold start: one bounded wait for the warm-up, then answer with
    // whatever arrived; the payload is marked degraded if still empty.
    await Promise.race([
      refreshLarozaIndex(),
      new Promise((r) => setTimeout(r, 10000)),
    ]);
    if (!larozaIndex.length) markDegraded();
  } else if (Date.now() - larozaIndexTs > LAROZA_REFRESH_MS) {
    void refreshLarozaIndex(); // stale index answers now, refresh behind it
  }
  const cleaned = stripGenericSearchWords(q) || q;
  const tokens = normalizeSearchText(cleaned).split(" ").filter((t) => t.length >= 2);
  if (!tokens.length) return [];
  const phrase = normalizeSearchText(cleaned);
  const scored: { entry: LarozaIndexEntry; score: number }[] = [];
  for (const entry of larozaIndex) {
    if (!tokens.every((t) => entry.haystack.includes(t))) continue;
    let score = tokens.length;
    if (phrase.length >= 3 && entry.haystack.includes(phrase)) score += 10;
    scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ entry }): UnifiedItem => {
    const r = entry.item;
    const title = r.displayTitle || r.seriesTitle || r.title || "";
    return {
      key: `laroza:${entry.badge}:${r.vid}`,
      section: "dubbed",
      badge: entry.badge,
      title,
      year: r.year ? String(r.year) : undefined,
      poster: r.poster || "",
      route: {
        pathname: "/dubbed/[id]",
        params: {
          id: String(r.vid),
          provider: "laroza",
          showId: String(r.vid),
          isMovie: r.isMovie && (r.episodeCount || 1) <= 1 ? "1" : "0",
          title,
          img: r.poster || "",
          languageLabel: r.isDubbed ? "مدبلج عربي" : r.isSubbed ? "مترجم" : entry.badge === "cartoon" ? "كرتون" : "أنميشن",
        },
      },
    };
  }).filter((i) => i.title);
}

function rankDubbed(items: UnifiedItem[], q: string, entry: SearchAliasEntry | null): UnifiedItem[] {
  if (!entry) return items;
  const wantsMovie = /فيلم|افلام|movie|film|awakening|بیداری|بيداري/i.test(q);
  const score = (i: UnifiedItem): number => {
    const t = normalizeSearchText(i.title);
    let sc = 0;
    if (t === normalizeSearchText(entry.canonical)) sc += 40;
    for (const alias of entry.aliases) {
      const a = normalizeSearchText(alias);
      if (t === a) sc += 35;
      else if (a.length >= 3 && t.includes(a)) sc += 12;
    }
    if (wantsMovie && /فيلم|movie|film/.test(t)) sc += 25;
    return sc;
  };
  return items
    .map((i, idx) => ({ i, idx, sc: score(i) }))
    .sort((a, b) => b.sc - a.sc || a.idx - b.idx)
    .map((x) => x.i);
}

// Warm the Laroza index shortly after boot, then keep it fresh.
setTimeout(() => { void refreshLarozaIndex(); }, 5000).unref?.();
setInterval(() => { void refreshLarozaIndex(); }, LAROZA_REFRESH_MS).unref?.();

function dedupe(items: UnifiedItem[]): UnifiedItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    if (seen.has(i.key)) return false;
    seen.add(i.key);
    return true;
  });
}

async function handleUnifiedSearch(req: any, res: any): Promise<void> {
  const q = String(req.query.q || "").trim();
  const tabRaw = String(req.query.tab || "all").toLowerCase();
  const tab = ["all", "anime", "dubbed", "donghua", "manga"].includes(tabRaw) ? tabRaw : "all";
  if (q.length < 2) {
    res.json({ q, tab, groups: { anime: [], dubbed: [], donghua: [], manga: [] }, total: 0 });
    return;
  }

  const entry = resolveSearchAlias(q);
  const cleanedQ = stripGenericSearchWords(q) || q;
  const cacheKey = `v2:${tab}:${q.toLowerCase()}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    res.setHeader("Cache-Control", "public, max-age=120");
    res.json({ ...hit.payload, cached: true });
    return;
  }

  const perGroup = tab === "all" ? 12 : 30;
  const perDubbedSource = tab === "all" ? 6 : 15;

  const allowed = (section: Section) => !entry || entry.sections.includes(section);
  const dubbedTerms: string[] = entry
    ? (Array.isArray(entry.terms.dubbed) ? entry.terms.dubbed : [String(entry.terms.dubbed || cleanedQ)])
    : [cleanedQ];
  const tasks: Record<Section, Promise<UnifiedItem[]> | null> = {
    anime: (tab === "all" || tab === "anime") && allowed("anime") ? searchAnime(cleanedQ, perGroup, entry) : null,
    donghua: (tab === "all" || tab === "donghua") && allowed("donghua") ? searchDonghua(cleanedQ, perGroup, entry) : null,
    dubbed:
      (tab === "all" || tab === "dubbed") && allowed("dubbed")
        ? Promise.allSettled(
            dubbedTerms.flatMap((term) => [
              searchDubbedAnime(term, perDubbedSource),
              searchAnimationDubbed(term, perDubbedSource),
              searchSpacetoon(term, perDubbedSource),
              searchCartoon2(term, perDubbedSource),
              searchCartoonLegacy(term, perDubbedSource),
              searchLaroza(term, perDubbedSource),
            ]),
          ).then((settled) =>
            rankDubbed(
              dedupe(settled.flatMap((s) => (s.status === "fulfilled" ? s.value : [])))
                // Known work: strict phrase relevance. Arabic free text:
                // token relevance, so a catalog answering an unmatched
                // Arabic query with its popular list is filtered out.
                // Latin free text keeps source matches (dubbed titles
                // are often Arabic-only).
                .filter((i) =>
                  entry
                    ? isRelevantSearchResult(q, entry, i.title, i.titleAr)
                    : !hasArabic(cleanedQ) || isRelevantSearchResult(cleanedQ, null, i.title, i.titleAr),
                ),
              q,
              entry,
            ).slice(0, tab === "all" ? 18 : 40),
          )
        : null,
    manga:
      (tab === "all" || tab === "manga") && allowed("manga")
        ? Promise.allSettled([
            searchMangaSource(cleanedQ, "manga", perGroup, entry),
            searchMangaSource(cleanedQ, "manhwa", perGroup, entry),
          ]).then((settled) =>
            dedupe(settled.flatMap((s) => (s.status === "fulfilled" ? s.value : []))),
          )
        : null,
  };

  const started = Date.now();
  const entries = Object.entries(tasks) as [Section, Promise<UnifiedItem[]> | null][];
  const settled = await Promise.allSettled(
    entries.map(([, p]) => p ?? Promise.resolve([] as UnifiedItem[])),
  );
  const groups: Record<Section, UnifiedItem[]> = {
    anime: [], dubbed: [], donghua: [], manga: [],
  };
  const timings: Record<string, number> = {};
  entries.forEach(([section], idx) => {
    const s = settled[idx];
    groups[section] = s.status === "fulfilled" ? s.value : [];
  });
  timings.totalMs = Date.now() - started;

  const payload = {
    q,
    tab,
    resolvedAlias: entry ? entry.canonical : undefined,
    groups,
    total:
      groups.anime.length + groups.dubbed.length +
      groups.donghua.length + groups.manga.length,
    timings,
  };

  const suspiciousEmpty = Boolean(entry) && (Object.keys(groups) as Section[]).some(
    (section) => entry!.sections.includes(section) && (tab === "all" || tab === section) && groups[section].length === 0,
  );

  const degraded = healthStore.getStore()?.degraded ?? false;
  if (degraded) {
    // A source timed out/errored: answer with what arrived, but store
    // nothing anywhere — the next identical query must retry upstream.
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...payload, degraded: true });
    return;
  }
  if (!suspiciousEmpty && cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  if (!suspiciousEmpty) cache.set(cacheKey, { ts: Date.now(), payload });
  res.setHeader("Cache-Control", "public, max-age=120");
  res.json(payload);
}

router.get("/search/unified", (req, res) => {
  void healthStore.run({ degraded: false, shared: new Map() }, () =>
    handleUnifiedSearch(req, res),
  );
});

export default router;
