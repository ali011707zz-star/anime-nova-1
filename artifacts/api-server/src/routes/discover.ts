import { Router, type Request, type Response } from "express";
import { logger } from "../lib/logger.js";
import { checkRateLimit, getClientIp } from "../lib/security.js";
import {
  buildSpoilerFreeRecap,
  buildWatchAndReadOrder,
  CURATED_ANIME_MANGA_BRIDGES,
  CURATED_WATCH_ORDERS,
  resolveMangaChapterBridge,
  stripHtml,
} from "../lib/animeDiscoveryLogic.mjs";

const router = Router();

const ANILIST_ENDPOINT = "https://graphql.anilist.co";
const LOCAL_PORT = Number(process.env.PORT || 5000);

// Bounded in-memory caches (TTL-based) to keep responses fast and avoid AniList 429s
const CACHE_TTL_24H = 24 * 60 * 60 * 1000;
const CACHE_TTL_15M = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 400;

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const watchOrderCache = new Map<number, CacheEntry<any>>();
const recapCache = new Map<number, CacheEntry<any>>();
const bridgeCache = new Map<string, CacheEntry<any>>();
const randomPoolCache = new Map<string, CacheEntry<any[]>>();
const arTranslateCache = new Map<string, string>();

function setBoundedCache<K, V>(map: Map<K, CacheEntry<V>>, key: K, data: V, ttlMs: number): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, { data, expiresAt: Date.now() + ttlMs });
}

function getBoundedCache<K, V>(map: Map<K, CacheEntry<V>>, key: K): V | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return null;
  }
  return hit.data;
}

async function queryAniList(query: string, variables: Record<string, any>): Promise<any | null> {
  try {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "AnimeNOVA/2.0",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.data ?? null;
  } catch (err: any) {
    logger.warn({ err: err?.message }, "[discover] AniList query failed");
    return null;
  }
}

async function translateToArabicLight(rawText: string): Promise<string> {
  const clean = stripHtml(rawText).slice(0, 700);
  if (!clean) return "";
  if (/[\u0600-\u06FF]/.test(clean) && !/[a-zA-Z]{20,}/.test(clean)) return clean;
  const cached = arTranslateCache.get(clean);
  if (cached) return cached;
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ar&dt=t&q=${encodeURIComponent(clean)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return clean;
    const data: any = await res.json();
    const translated = Array.isArray(data?.[0])
      ? data[0].map((part: any) => (Array.isArray(part) ? String(part[0] || "") : "")).join("").trim()
      : "";
    if (translated) {
      if (arTranslateCache.size > 500) {
        const first = arTranslateCache.keys().next().value;
        if (first) arTranslateCache.delete(first);
      }
      arTranslateCache.set(clean, translated);
      return translated;
    }
  } catch {}
  return clean;
}

async function fetchLocalMangaCatalog(params: { source: "manga" | "manhwa"; page?: number; search?: string; genre?: string }): Promise<any[]> {
  try {
    const qs = new URLSearchParams();
    qs.set("source", params.source);
    if (params.page) qs.set("page", String(params.page));
    if (params.search) qs.set("search", params.search);
    if (params.genre) qs.set("genre", params.genre);
    const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/api/manga/catalog?${qs.toString()}`, {
      headers: { "x-internal": "1", Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. RANDOM PICKER ("فاجئني بعمل") — GET /api/discover/random
   Query: mediaType=all|anime|manhwa|manga & genre=Action|Mystery|... & exclude=id1,id2
═══════════════════════════════════════════════════════════════════════════ */
const ALLOWED_ANIME_GENRES = new Set([
  "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror",
  "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life",
  "Sports", "Supernatural", "Thriller",
]);

const ANIME_RANDOM_QUERY = `
query ($page: Int, $genre: String) {
  Page(page: $page, perPage: 30) {
    media(
      type: ANIME,
      genre: $genre,
      isAdult: false,
      averageScore_greater: 68,
      sort: [POPULARITY_DESC, SCORE_DESC]
    ) {
      id
      title { romaji english }
      coverImage { extraLarge large }
      bannerImage
      averageScore
      episodes
      seasonYear
      format
      genres
      description(asHtml: false)
    }
  }
}`;

router.get("/discover/random", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`disc_rand:${ip}`, 45, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول بعد لحظات" });
    return;
  }

  const rawType = String(req.query.mediaType || "all").toLowerCase();
  const mediaType: "all" | "anime" | "manhwa" | "manga" =
    rawType === "anime" || rawType === "manhwa" || rawType === "manga" ? rawType : "all";
  const rawGenre = String(req.query.genre || "").trim();
  const genre = ALLOWED_ANIME_GENRES.has(rawGenre) ? rawGenre : undefined;
  const excludeSet = new Set(
    String(req.query.exclude || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50),
  );

  // Decide concrete bucket when mediaType === "all"
  const pickedType: "anime" | "manhwa" | "manga" =
    mediaType === "all"
      ? (["anime", "anime", "manhwa", "manga"][Math.floor(Math.random() * 4)] as any)
      : mediaType;

  try {
    if (pickedType === "anime") {
      const poolKey = `anime:${genre || "ALL"}`;
      let pool = getBoundedCache(randomPoolCache, poolKey);
      if (!pool || pool.length < 10) {
        const randomPage = genre ? Math.floor(Math.random() * 4) + 1 : Math.floor(Math.random() * 8) + 1;
        const data = await queryAniList(ANIME_RANDOM_QUERY, { page: randomPage, genre: genre || undefined });
        const list = Array.isArray(data?.Page?.media) ? data.Page.media : [];
        // Fallback to page 1 if sparse genre
        const finalList =
          list.length > 0
            ? list
            : (await queryAniList(ANIME_RANDOM_QUERY, { page: 1, genre: genre || undefined }))?.Page?.media || [];
        pool = finalList;
        if (pool.length > 0) setBoundedCache(randomPoolCache, poolKey, pool, CACHE_TTL_15M);
      }

      if (!pool || pool.length === 0) {
        res.status(404).json({ error: "لم يُعثر على عمل مطابق حالياً، جرّب تصنيفاً آخر" });
        return;
      }

      const candidates = pool.filter((m: any) => !excludeSet.has(String(m.id)));
      const sourcePool = candidates.length > 0 ? candidates : pool;
      const picked = sourcePool[Math.floor(Math.random() * sourcePool.length)];
      const descAr = picked.description ? await translateToArabicLight(picked.description) : "";

      res.json({
        item: {
          id: String(picked.id),
          mediaType: "anime",
          title: picked.title?.english || picked.title?.romaji || "",
          romaji: picked.title?.romaji || "",
          cover: picked.coverImage?.extraLarge || picked.coverImage?.large || "",
          banner: picked.bannerImage || "",
          score: picked.averageScore ? Number((picked.averageScore / 10).toFixed(1)) : null,
          episodes: picked.episodes || null,
          year: picked.seasonYear || null,
          format: picked.format || "TV",
          genres: Array.isArray(picked.genres) ? picked.genres.slice(0, 4) : [],
          synopsisAr: descAr,
          route: `/anime/${picked.id}`,
        },
      });
      return;
    }

    // Manga or Manhwa random pick from live catalog
    const poolKey = `${pickedType}:${genre || "ALL"}`;
    let pool = getBoundedCache(randomPoolCache, poolKey);
    if (!pool || pool.length < 5) {
      const randPage = Math.floor(Math.random() * 3) + 1;
      let items = await fetchLocalMangaCatalog({ source: pickedType, page: randPage, genre });
      if (items.length === 0) {
        items = await fetchLocalMangaCatalog({ source: pickedType, page: 1 });
      }
      // Optional local genre filter if upstream ignored genre
      if (genre && items.length > 0) {
        const gLow = genre.toLowerCase();
        const filtered = items.filter((it: any) => {
          const gs = Array.isArray(it.genres) ? it.genres.map((x: any) => String(x).toLowerCase()) : [];
          return gs.some((x: string) => x.includes(gLow));
        });
        if (filtered.length >= 3) items = filtered;
      }
      pool = items.filter((it: any) => it && it.id && (it.title || it.titleAr));
      if (pool.length > 0) setBoundedCache(randomPoolCache, poolKey, pool, CACHE_TTL_15M);
    }

    if (!pool || pool.length === 0) {
      res.status(404).json({ error: "لم يُعثر على عمل مطابق حالياً، جرّب تصنيفاً آخر" });
      return;
    }

    const candidates = pool.filter((m: any) => !excludeSet.has(String(m.id)));
    const sourcePool = candidates.length > 0 ? candidates : pool;
    const picked = sourcePool[Math.floor(Math.random() * sourcePool.length)];
    const rawDesc = String(picked.descriptionAr || picked.description || "");
    const descAr = rawDesc ? await translateToArabicLight(rawDesc) : "";

    res.json({
      item: {
        id: String(picked.id),
        mediaType: pickedType,
        title: String(picked.titleAr || picked.title || picked.name || ""),
        romaji: String(picked.title || ""),
        cover: String(picked.cover || picked.image || picked.poster || ""),
        banner: String(picked.banner || ""),
        score: typeof picked.score === "number" ? Number(picked.score.toFixed(1)) : null,
        episodes: picked.chaptersCount || picked.chapters || null,
        year: picked.year || null,
        format: pickedType === "manhwa" ? "مانهوا" : "مانجا",
        genres: Array.isArray(picked.genres) ? picked.genres.slice(0, 4) : [],
        synopsisAr: descAr,
        route: `/manga/${encodeURIComponent(String(picked.id))}`,
      },
    });
  } catch (err: any) {
    logger.error({ err: err?.message }, "[discover/random] failed");
    res.status(500).json({ error: "تعذر اقتراح عمل عشوائي حالياً" });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   2. WATCH & READ ORDER — GET /api/anime/:id/watch-order
═══════════════════════════════════════════════════════════════════════════ */
const RELATIONS_BATCH_QUERY = `
query ($ids: [Int]) {
  Page(page: 1, perPage: 30) {
    media(id_in: $ids) {
      id
      type
      format
      countryOfOrigin
      seasonYear
      startDate { year month day }
      episodes
      chapters
      volumes
      averageScore
      title { romaji english }
      coverImage { large medium }
      relations {
        edges {
          relationType
          node {
            id
            type
            format
            countryOfOrigin
            seasonYear
            startDate { year month day }
            episodes
            chapters
            volumes
            averageScore
            title { romaji english }
            coverImage { large medium }
          }
        }
      }
    }
  }
}`;

router.get("/anime/:id/watch-order", async (req: Request, res: Response) => {
  const animeId = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(animeId) || animeId <= 0) {
    res.status(400).json({ error: "معرّف الأنمي غير صالح" });
    return;
  }

  const cached = getBoundedCache(watchOrderCache, animeId);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(cached);
    return;
  }

  try {
    const nodesById = new Map<number, any>();

    // Check if part of a curated franchise so we fetch all curated IDs in 1 batch
    const curatedMatch = CURATED_WATCH_ORDERS.find((c) => c.ids.some((x) => x.id === animeId));
    const seedIds = curatedMatch
      ? Array.from(new Set([animeId, ...curatedMatch.ids.map((x) => x.id)]))
      : [animeId];

    // Hop 1: fetch seed node(s)
    const hop1 = await queryAniList(RELATIONS_BATCH_QUERY, { ids: seedIds });
    const hop1Media: any[] = hop1?.Page?.media || [];
    const nextIdsToFetch = new Set<number>();

    for (const m of hop1Media) {
      if (!m?.id) continue;
      nodesById.set(m.id, m);
      for (const e of m.relations?.edges || []) {
        const n = e?.node;
        if (!n?.id) continue;
        if (m.id === animeId) n._relationFromCurrent = e.relationType;
        if (!nodesById.has(n.id)) nodesById.set(n.id, n);
        if (n.type === "ANIME" && (e.relationType === "PREQUEL" || e.relationType === "SEQUEL")) {
          if (!seedIds.includes(n.id)) nextIdsToFetch.add(n.id);
        }
      }
    }

    // Hop 2: expand PREQUEL/SEQUEL chain (capped at 18 nodes for speed)
    if (!curatedMatch && nextIdsToFetch.size > 0) {
      const hop2Ids = Array.from(nextIdsToFetch).slice(0, 18);
      const hop2 = await queryAniList(RELATIONS_BATCH_QUERY, { ids: hop2Ids });
      const hop3Ids = new Set<number>();
      for (const m of hop2?.Page?.media || []) {
        if (!m?.id) continue;
        const prevRel = nodesById.get(m.id)?._relationFromCurrent;
        if (prevRel) m._relationFromCurrent = prevRel;
        nodesById.set(m.id, m);
        for (const e of m.relations?.edges || []) {
          const n = e?.node;
          if (!n?.id) continue;
          if (!nodesById.has(n.id)) nodesById.set(n.id, n);
          if (n.type === "ANIME" && (e.relationType === "PREQUEL" || e.relationType === "SEQUEL") && !nodesById.get(n.id)?.relations) {
            hop3Ids.add(n.id);
          }
        }
      }

      // Hop 3 (handles long multi-season franchises like 4-6 seasons)
      if (hop3Ids.size > 0) {
        const hop3 = await queryAniList(RELATIONS_BATCH_QUERY, { ids: Array.from(hop3Ids).slice(0, 15) });
        for (const m of hop3?.Page?.media || []) {
          if (!m?.id) continue;
          nodesById.set(m.id, m);
          for (const e of m.relations?.edges || []) {
            if (e?.node?.id && !nodesById.has(e.node.id)) {
              nodesById.set(e.node.id, e.node);
            }
          }
        }
      }
    }

    const result = buildWatchAndReadOrder(animeId, nodesById);
    setBoundedCache(watchOrderCache, animeId, result, CACHE_TTL_24H);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(result);
  } catch (err: any) {
    logger.error({ err: err?.message, animeId }, "[discover/watch-order] failed");
    res.status(500).json({ error: "تعذر جلب ترتيب المشاهدة حالياً" });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   3. SPOILER-FREE PREVIOUS SEASONS RECAP (Option A) — GET /api/anime/:id/recap
═══════════════════════════════════════════════════════════════════════════ */
const PREQUEL_NODE_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    seasonYear
    startDate { year }
    episodes
    title { romaji english }
    coverImage { large medium }
    description(asHtml: false)
    characters(role: MAIN, sort: [ROLE, FAVOURITES_DESC], perPage: 6) {
      edges {
        role
        node {
          id
          name { full native }
          image { large medium }
        }
      }
    }
    relations {
      edges {
        relationType
        node {
          id
          type
          format
        }
      }
    }
  }
}`;

router.get("/anime/:id/recap", async (req: Request, res: Response) => {
  const animeId = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(animeId) || animeId <= 0) {
    res.status(400).json({ error: "معرّف الأنمي غير صالح" });
    return;
  }

  const cached = getBoundedCache(recapCache, animeId);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(cached);
    return;
  }

  try {
    // Walk strictly backwards along PREQUEL edges (max 5 seasons) — ZERO spoilers for current/future seasons!
    const visited = new Set<number>([animeId]);
    const prequelsReverse: any[] = [];

    let cursorId: number | null = animeId;
    for (let depth = 0; depth < 5 && cursorId !== null; depth++) {
      const data = await queryAniList(PREQUEL_NODE_QUERY, { id: cursorId });
      const media = data?.Media;
      if (!media) break;

      if (depth > 0) {
        prequelsReverse.push(media);
      }

      // Find the next PREQUEL anime
      const prequelEdge = (media.relations?.edges || []).find(
        (e: any) =>
          e?.relationType === "PREQUEL" &&
          e?.node?.type === "ANIME" &&
          e?.node?.id &&
          !visited.has(e.node.id),
      );
      if (!prequelEdge) break;
      cursorId = prequelEdge.node.id;
      visited.add(cursorId!);
    }

    if (prequelsReverse.length === 0) {
      const empty = { hasRecap: false, seasons: [], characters: [] };
      setBoundedCache(recapCache, animeId, empty, CACHE_TTL_24H);
      res.json(empty);
      return;
    }

    const chronological = prequelsReverse.reverse();
    // Translate each prequel's English synopsis to clean Arabic in parallel
    await Promise.all(
      chronological.map(async (node) => {
        node.descriptionAr = node.description ? await translateToArabicLight(node.description) : "";
      }),
    );

    const recap = buildSpoilerFreeRecap(chronological);
    setBoundedCache(recapCache, animeId, recap, CACHE_TTL_24H);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(recap);
  } catch (err: any) {
    logger.error({ err: err?.message, animeId }, "[discover/recap] failed");
    res.status(500).json({ error: "تعذر تجهيز ملخص المواسم السابقة" });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   4. ANIME -> MANGA/MANHWA BRIDGE — GET /api/anime/:id/manga-bridge?episode=N
═══════════════════════════════════════════════════════════════════════════ */
const ANIME_ADAPTATION_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    episodes
    title { romaji english }
    relations {
      edges {
        relationType
        node {
          id
          type
          format
          countryOfOrigin
          title { romaji english }
        }
      }
    }
  }
}`;

router.get("/anime/:id/manga-bridge", async (req: Request, res: Response) => {
  const animeId = parseInt(String(req.params.id || ""), 10);
  const episode = parseInt(String(req.query.episode || "0"), 10) || 0;
  if (!Number.isFinite(animeId) || animeId <= 0) {
    res.status(400).json({ error: "معرّف الأنمي غير صالح" });
    return;
  }

  const cacheKey = `${animeId}:${episode}`;
  const cached = getBoundedCache(bridgeCache, cacheKey);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json(cached);
    return;
  }

  try {
    const curated = (CURATED_ANIME_MANGA_BRIDGES as any)[animeId] || null;
    const data = await queryAniList(ANIME_ADAPTATION_QUERY, { id: animeId });
    const media = data?.Media;

    const animeTitles = [media?.title?.english, media?.title?.romaji].filter(Boolean) as string[];
    const adaptationNodes = (media?.relations?.edges || [])
      .filter((e: any) => e?.relationType === "ADAPTATION" && e?.node?.type === "MANGA")
      .map((e: any) => e.node);

    const adaptationTitles: string[] = [];
    let preferManhwa = curated?.mediaKind === "manhwa";
    for (const ad of adaptationNodes) {
      if (ad?.title?.english) adaptationTitles.push(ad.title.english);
      if (ad?.title?.romaji) adaptationTitles.push(ad.title.romaji);
      if (ad?.countryOfOrigin === "KR" || ad?.countryOfOrigin === "CN") preferManhwa = true;
    }

    const searchTerm =
      curated?.mangaTitles?.[0] ||
      adaptationTitles[0] ||
      animeTitles[0] ||
      "";

    if (!searchTerm) {
      const empty = { found: false, exact: false, manga: null, targetChapter: null, seasonEndChapter: null, chapterNote: "" };
      setBoundedCache(bridgeCache, cacheKey, empty, CACHE_TTL_15M);
      res.json(empty);
      return;
    }

    // Search both manhwa and manga catalogs in parallel for best match
    const [primaryItems, secondaryItems] = await Promise.all([
      fetchLocalMangaCatalog({ source: preferManhwa ? "manhwa" : "manga", search: searchTerm, page: 1 }),
      fetchLocalMangaCatalog({ source: preferManhwa ? "manga" : "manhwa", search: searchTerm, page: 1 }),
    ]);

    const combinedCatalog = [...primaryItems, ...secondaryItems];
    const result = resolveMangaChapterBridge({
      animeId,
      episode,
      totalEpisodes: media?.episodes || curated?.episodes,
      animeTitles,
      adaptationTitles,
      catalogItems: combinedCatalog,
    });

    setBoundedCache(bridgeCache, cacheKey, result, result.found ? CACHE_TTL_24H : CACHE_TTL_15M);
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json(result);
  } catch (err: any) {
    logger.error({ err: err?.message, animeId }, "[discover/manga-bridge] failed");
    res.status(500).json({ error: "تعذر فحص الربط مع المانجا/المانهوا" });
  }
});

export default router;
