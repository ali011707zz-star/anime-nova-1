import { Router } from "express";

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

async function fetchJson(path: string, timeoutMs: number, init?: RequestInit): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${internalBase()}${path}`, { ...init, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const hasArabic = (s: string) => /[\u0600-\u06FF]/.test(s);

async function arabicTitleIds(q: string): Promise<number[]> {
  if (!hasArabic(q)) return [];
  const data = await fetchJson(`/anime/title-ar/search?q=${encodeURIComponent(q)}`, 3000);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .map((i: any) => Number(i.id))
    .filter((id: number) => Number.isSafeInteger(id) && id > 0)
    .slice(0, 30);
}

async function translateToEnglish(q: string): Promise<string> {
  if (!hasArabic(q)) return q;
  const data = await fetchJson(
    `/anime/translate?text=${encodeURIComponent(q)}&from=ar&to=en&kind=search`,
    3500,
  );
  const t = String(data?.translated || "").trim();
  return t && !hasArabic(t) ? t : q;
}

const ANILIST_FIELDS =
  "id countryOfOrigin title { romaji english native } coverImage { large extraLarge } averageScore format startDate { year } genres";

async function anilistMedia(body: object, timeoutMs = 6000): Promise<any[]> {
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
  return {
    key: `${badge}:${m.id}`,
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
      },
    },
  };
}

async function searchAnime(q: string, limit: number): Promise<UnifiedItem[]> {
  const ids = await arabicTitleIds(q);
  let media: any[];
  if (ids.length) {
    media = await anilistMedia({
      query: `query ($page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(id_in: [${ids.join(",")}], type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: [POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { page: 1, perPage: limit },
    });
  } else {
    const term = await translateToEnglish(q);
    media = await anilistMedia({
      query: `query ($search: String, $page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(search: $search, type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: [SEARCH_MATCH, POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { search: term, page: 1, perPage: limit },
    });
  }
  // Donghua has its own tab; keep the anime tab for non-CN works.
  return media
    .filter((m) => m.countryOfOrigin !== "CN")
    .map((m) => animeItem(m, "anime", "subbed"))
    .filter(Boolean) as UnifiedItem[];
}

async function searchDonghua(q: string, limit: number): Promise<UnifiedItem[]> {
  const ids = await arabicTitleIds(q);
  let media: any[];
  if (ids.length) {
    media = await anilistMedia({
      query: `query ($page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(id_in: [${ids.join(",")}], type: ANIME, countryOfOrigin: "CN", isAdult: false, genre_not_in: ["Hentai"], sort: [POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { page: 1, perPage: limit },
    });
  } else {
    const term = await translateToEnglish(q);
    media = await anilistMedia({
      query: `query ($search: String, $page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(search: $search, type: ANIME, countryOfOrigin: "CN", isAdult: false, genre_not_in: ["Hentai"], sort: [SEARCH_MATCH, POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
      variables: { search: term, page: 1, perPage: limit },
    });
  }
  return media
    .map((m) => animeItem(m, "donghua", "donghua"))
    .filter(Boolean) as UnifiedItem[];
}


async function trendingAnime(limit: number): Promise<UnifiedItem[]> {
  const media = await anilistMedia({
    query: `query ($page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: [POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
    variables: { page: 1, perPage: Math.min(30, limit * 2) },
  });
  return media
    .filter((m) => m.countryOfOrigin !== "CN")
    .map((m) => animeItem(m, "anime", "subbed"))
    .filter(Boolean)
    .slice(0, limit) as UnifiedItem[];
}

async function trendingDonghua(limit: number): Promise<UnifiedItem[]> {
  const media = await anilistMedia({
    query: `query ($page: Int, $perPage: Int) { Page(page: $page, perPage: $perPage) { media(type: ANIME, countryOfOrigin: "CN", isAdult: false, genre_not_in: ["Hentai"], sort: [POPULARITY_DESC]) { ${ANILIST_FIELDS} } } }`,
    variables: { page: 1, perPage: limit },
  });
  return media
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
): Promise<UnifiedItem[]> {
  const data = await fetchJson(
    `/manga/catalog?source=${source}&page=1&search=${enc(q)}`,
    9000,
  );
  const rows = Array.isArray(data?.items) ? data.items : [];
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

function dedupe(items: UnifiedItem[]): UnifiedItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    if (seen.has(i.key)) return false;
    seen.add(i.key);
    return true;
  });
}

router.get("/search/unified", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const tabRaw = String(req.query.tab || "all").toLowerCase();
  const tab = ["all", "anime", "dubbed", "donghua", "manga"].includes(tabRaw) ? tabRaw : "all";
  if (q.length < 2) {
    res.json({ q, tab, groups: { anime: [], dubbed: [], donghua: [], manga: [] }, total: 0 });
    return;
  }

  const cacheKey = `${tab}:${q.toLowerCase()}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    res.setHeader("Cache-Control", "public, max-age=120");
    res.json({ ...hit.payload, cached: true });
    return;
  }

  const perGroup = tab === "all" ? 12 : 30;
  const perDubbedSource = tab === "all" ? 6 : 15;

  const tasks: Record<Section, Promise<UnifiedItem[]> | null> = {
    anime: tab === "all" || tab === "anime" ? searchAnime(q, perGroup) : null,
    donghua: tab === "all" || tab === "donghua" ? searchDonghua(q, perGroup) : null,
    dubbed:
      tab === "all" || tab === "dubbed"
        ? Promise.allSettled([
            searchDubbedAnime(q, perDubbedSource),
            searchAnimationDubbed(q, perDubbedSource),
            searchSpacetoon(q, perDubbedSource),
            searchCartoon2(q, perDubbedSource),
            searchCartoonLegacy(q, perDubbedSource),
          ]).then((settled) =>
            dedupe(
              settled.flatMap((s) => (s.status === "fulfilled" ? s.value : [])),
            ).slice(0, tab === "all" ? 18 : 40),
          )
        : null,
    manga:
      tab === "all" || tab === "manga"
        ? Promise.allSettled([
            searchMangaSource(q, "manga", perGroup),
            searchMangaSource(q, "manhwa", perGroup),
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
    groups,
    total:
      groups.anime.length + groups.dubbed.length +
      groups.donghua.length + groups.manga.length,
    timings,
  };

  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(cacheKey, { ts: Date.now(), payload });

  res.setHeader("Cache-Control", "public, max-age=120");
  res.json(payload);
});


/* Idle-state mini poster suggestions, shown inside the tabs area before
   typing. Reuses each section's existing catalog/trending source with an
   empty query (light, already cached upstream) and caches the mixed
   payload server-side for 30 minutes; the client additionally caches it
   on-device and poster images use force-cache. */
const SUGGESTIONS_TTL_MS = 30 * 60 * 1000;
const suggestionsCache = new Map<string, { ts: number; payload: any }>();

function interleave(groups: Record<Section, UnifiedItem[]>, limit: number): UnifiedItem[] {
  const order: Section[] = ["anime", "dubbed", "donghua", "manga"];
  const out: UnifiedItem[] = [];
  for (let i = 0; out.length < limit; i += 1) {
    let added = false;
    for (const section of order) {
      const item = groups[section][i];
      if (item) { out.push(item); added = true; if (out.length >= limit) break; }
    }
    if (!added) break;
  }
  return dedupe(out);
}

router.get("/search/unified/suggestions", async (req, res) => {
  const tabRaw = String(req.query.tab || "all").toLowerCase();
  const tab = ["all", "anime", "dubbed", "donghua", "manga"].includes(tabRaw) ? tabRaw : "all";
  const hit = suggestionsCache.get(tab);
  if (hit && Date.now() - hit.ts < SUGGESTIONS_TTL_MS) {
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json({ ...hit.payload, cached: true });
    return;
  }
  const perGroup = tab === "all" ? 8 : 18;
  const perDubbedSource = tab === "all" ? 3 : 5;
  const withPoster = (items: UnifiedItem[]) => items.filter((i) => i.poster);
  const tasks: Record<Section, Promise<UnifiedItem[]> | null> = {
    anime: tab === "all" || tab === "anime" ? trendingAnime(perGroup) : null,
    donghua: tab === "all" || tab === "donghua" ? trendingDonghua(perGroup) : null,
    dubbed:
      tab === "all" || tab === "dubbed"
        ? Promise.allSettled([
            searchDubbedAnime("", perDubbedSource),
            searchAnimationDubbed("", perDubbedSource),
            searchSpacetoon("", perDubbedSource),
            searchCartoon2("", perDubbedSource),
            searchCartoonLegacy("", perDubbedSource),
          ]).then((settled) => {
            const lists = settled.map((x) => (x.status === "fulfilled" ? x.value : []));
            const mixed: UnifiedItem[] = [];
            for (let i = 0; mixed.length < 20; i += 1) {
              let added = false;
              for (const list of lists) {
                if (list[i]) { mixed.push(list[i]); added = true; }
              }
              if (!added) break;
            }
            return withPoster(dedupe(mixed)).slice(0, tab === "all" ? 12 : 20);
          })
        : null,
    manga:
      tab === "all" || tab === "manga"
        ? Promise.allSettled([
            searchMangaSource("", "manga", tab === "all" ? 5 : 10),
            searchMangaSource("", "manhwa", tab === "all" ? 5 : 10),
          ]).then((settled) => {
            const lists = settled.map((x) => (x.status === "fulfilled" ? x.value : []));
            const mixed: UnifiedItem[] = [];
            for (let i = 0; mixed.length < 20; i += 1) {
              let added = false;
              for (const list of lists) {
                if (list[i]) { mixed.push(list[i]); added = true; }
              }
              if (!added) break;
            }
            return withPoster(dedupe(mixed));
          })
        : null,
  };
  const entries = Object.entries(tasks) as [Section, Promise<UnifiedItem[]> | null][];
  const settled = await Promise.allSettled(
    entries.map(([, task]) => task ?? Promise.resolve([] as UnifiedItem[])),
  );
  const groups: Record<Section, UnifiedItem[]> = { anime: [], dubbed: [], donghua: [], manga: [] };
  entries.forEach(([section], idx) => {
    const x = settled[idx];
    groups[section] = x.status === "fulfilled" ? withPoster(x.value) : [];
  });
  const items = tab === "all"
    ? interleave(groups, 20)
    : groups[tab as Section].slice(0, 20);
  const payload = { tab, groups, items, total: items.length };
  suggestionsCache.set(tab, { ts: Date.now(), payload });
  res.setHeader("Cache-Control", "public, max-age=1800");
  res.json(payload);
});

export default router;
