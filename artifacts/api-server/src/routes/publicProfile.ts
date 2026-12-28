import { Router, type Request, type Response } from "express";
import { sbSelect, sbSelectAll, sbUpsert } from "../lib/supabaseClient.js";
import { checkRateLimit, getClientIp, getMobileUserId, getMobileUserAuth, getRequestAppScope, isSafeImageDataUrl, type AppScope } from "../lib/security.js";
import { scopedTable, usersTable } from "../lib/accountScope.js";
import { persistAvatarToDiskIfDataUrl } from "../lib/avatarStorage.js";
import {
  buildPublicProfilePayload,
  computeServerProfileStats,
  computeSharedFavorites,
  mergePublicPrefs,
  sanitizePublicPrefs,
} from "../lib/publicProfileLogic.mjs";

const router = Router();

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const PUBLIC_PROFILE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const CREATOR_WORKS_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CHAR_SEARCH_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

const publicProfileCache = new Map<string, CacheEntry<any>>();
const creatorWorksCache = new Map<string, CacheEntry<any>>();
const charSearchCache = new Map<string, CacheEntry<any>>();

function cacheGet<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function cacheSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number, maxEntries = 400) {
  if (map.size >= maxEntries) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function getAuthUserId(req: Request): string | null {
  const mobileUserId = getMobileUserId(req);
  if (mobileUserId) return mobileUserId;
  return (req.session as any)?.userId || (req.session as any)?.emailUserId || null;
}

function getScope(req: Request): AppScope {
  return getMobileUserAuth(req)?.scope || ((req.session as any)?.appScope === "film" ? "film" : getRequestAppScope(req));
}
function prefsStorageKey(userId: string, scope: AppScope = "anime"): string {
  return scope === "film" ? `film_public_prefs:${userId}` : `user_public_prefs:${userId}`;
}

export async function loadUserPublicPrefs(userId: string, scope: AppScope = "anime"): Promise<any> {
  try {
    const rows = await sbSelect("app_config", { key: `eq.${prefsStorageKey(userId, scope)}` }, { limit: 1 });
    const raw = rows?.[0]?.value;
    if (!raw) return sanitizePublicPrefs({});
    return sanitizePublicPrefs(JSON.parse(raw));
  } catch {
    return sanitizePublicPrefs({});
  }
}

async function saveUserPublicPrefs(userId: string, prefs: any, scope: AppScope = "anime"): Promise<any> {
  const existing = await loadUserPublicPrefs(userId, scope);
  const sanitized = mergePublicPrefs(existing, prefs);
  await sbUpsert("app_config", { key: prefsStorageKey(userId, scope), value: JSON.stringify(sanitized) }, "key");
  publicProfileCache.delete(`${scope}:${userId}`);
  return sanitized;
}

async function fetchAniListGraphQL(query: string, variables: Record<string, any>): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const resp = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "AnimeNovaServer/1.0",
      },
      body: JSON.stringify({ query, variables }),
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    const json: any = await resp.json().catch(() => null);
    return json?.data ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── 1. User's own public profile preferences (isPublic + Top 5 Shelf) ─────────
router.get("/user/public-profile-prefs", async (req: Request, res: Response) => {
  const userId = getAuthUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const prefs = await loadUserPublicPrefs(userId, getScope(req));
  res.setHeader("Cache-Control", "no-store");
  res.json({ prefs });
});

router.put("/user/public-profile-prefs", async (req: Request, res: Response) => {
  const userId = getAuthUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const ip = getClientIp(req);
  if (!checkRateLimit(`pub_prefs:${ip}:${userId}`, 40, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول بعد لحظات" });
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? { ...req.body } : {};
    if (typeof body.bannerUrl === "string" && body.bannerUrl.trim().startsWith("data:")) {
      if (!isSafeImageDataUrl(body.bannerUrl)) {
        res.status(400).json({ error: "صيغة أو حجم صورة الخلفية غير مسموح به" });
        return;
      }
      body.bannerUrl = persistAvatarToDiskIfDataUrl(body.bannerUrl.trim()) || "";
    }
    const saved = await saveUserPublicPrefs(userId, body, getScope(req));
    res.json({ prefs: saved });
  } catch (err) {
    console.error("[publicProfile] PUT prefs error:", err);
    res.status(500).json({ error: "تعذّر حفظ الإعدادات" });
  }
});

// ── 1b. GET Authenticated User Full Stats (uncapped history + manga reads) ───
router.get("/user/profile-stats", async (req: Request, res: Response) => {
  const userId = getAuthUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول أولاً" });
    return;
  }
  try {
    const scope = getScope(req);
    const [favoritesRows, historyRows, mangaRows] = await Promise.all([
      sbSelectAll(scopedTable(scope, "favorites"), { user_id: `eq.${userId}`, order: "added_at.desc" }, { maxRows: 2000, pageSize: 1000 }).catch(() => []),
      sbSelectAll(scopedTable(scope, "watch_history"), { user_id: `eq.${userId}`, order: "watched_at.desc" }, { maxRows: 10000, pageSize: 1000 }).catch(() => []),
      scope === "film" ? Promise.resolve([] as any[]) : sbSelect("app_config", { key: `eq.user_manga_reads:${userId}` }, { select: "value", limit: 1 }).catch(() => []),
    ]);
    const mangaReadsValue = mangaRows?.[0]?.value ?? null;
    const computed = computeServerProfileStats({
      historyRows,
      favoritesRows,
      mangaReadsValue,
      scope,
    });
    res.json({ stats: computed.stats });
  } catch (err) {
    console.error("[publicProfile] GET /user/profile-stats error:", err);
    res.status(500).json({ error: "تعذّر تحميل الإحصائيات" });
  }
});

// ── 2. Public User Profile (safe, cached 2 min) ───────────────────────────────
router.get("/users/:userId/public-profile", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`pub_prof:${ip}`, 90, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });
    return;
  }

  const userId = String(req.params.userId || "").trim().slice(0, 80);
  if (!userId || !/^[a-zA-Z0-9_.:-]+$/.test(userId)) {
    res.status(400).json({ error: "معرّف مستخدم غير صالح" });
    return;
  }

  const scope = getScope(req);
  const cacheKey = `${scope}:${userId}`;
  const viewerId = getAuthUserId(req);
  const attachShared = async (baseProfile: any) => {
    if (!viewerId || viewerId === userId || !baseProfile?.isPublic || baseProfile.showFavorites === false || !baseProfile.favorites?.length) {
      return baseProfile;
    }
    try {
      const viewerFavs = await sbSelect(scopedTable(scope, "favorites"), { user_id: `eq.${viewerId}` }, { select: "anime_id", limit: 2000 });
      const { sharedCount, sharedFavorites } = computeSharedFavorites(baseProfile.favorites, viewerFavs);
      return { ...baseProfile, sharedCount, sharedFavorites };
    } catch {
      return baseProfile;
    }
  };

  const cached = cacheGet(publicProfileCache, cacheKey);
  if (cached) {
    res.setHeader("Cache-Control", viewerId ? "private, max-age=30" : "public, max-age=60");
    res.json({ profile: await attachShared(cached) });
    return;
  }

  try {
    const userRows = await sbSelect(usersTable(scope), { id: `eq.${userId}` }, { limit: 1 });
    const user = userRows?.[0];
    if (!user) {
      res.status(404).json({ error: "المستخدم غير موجود" });
      return;
    }

    const prefs = await loadUserPublicPrefs(userId, getScope(req));
    if (!prefs.isPublic) {
      const hiddenPayload = buildPublicProfilePayload({ user, prefs, scope });
      cacheSet(publicProfileCache, cacheKey, hiddenPayload, PUBLIC_PROFILE_TTL_MS, 500);
      res.setHeader("Cache-Control", "public, max-age=60");
      res.json({ profile: hiddenPayload });
      return;
    }

    const [favoritesRows, historyRows, mangaRows, commentRows] = await Promise.all([
      sbSelectAll(scopedTable(scope, "favorites"), { user_id: `eq.${userId}`, order: "added_at.desc" }, { maxRows: 2000, pageSize: 1000 }).catch(() => []),
      sbSelectAll(scopedTable(scope, "watch_history"), { user_id: `eq.${userId}`, order: "watched_at.desc" }, { maxRows: 10000, pageSize: 1000 }).catch(() => []),
      scope === "film" ? Promise.resolve([] as any[]) : sbSelect("app_config", { key: `eq.user_manga_reads:${userId}` }, { select: "value", limit: 1 }).catch(() => []),
      prefs.showComments === false
        ? Promise.resolve([] as any[])
        : sbSelect(scopedTable(scope, "comments"), { user_id: `eq.${userId}` }, { select: "id", limit: 1000 }).catch(() => []),
    ]);
    const mangaReadsValue = mangaRows?.[0]?.value ?? null;
    const commentsCount = Array.isArray(commentRows) ? commentRows.length : 0;
    const profile = buildPublicProfilePayload({ user, prefs, favoritesRows, historyRows, mangaReadsValue, commentsCount, scope });
    cacheSet(publicProfileCache, cacheKey, profile, PUBLIC_PROFILE_TTL_MS, 500);
    res.setHeader("Cache-Control", viewerId ? "private, max-age=30" : "public, max-age=60");
    res.json({ profile: await attachShared(profile) });
  } catch (err) {
    console.error("[publicProfile] GET profile error:", err);
    res.status(500).json({ error: "تعذّر تحميل الملف الشخصي" });
  }
});

// ── 3. Studio & Author Works (cached 12 hours) ────────────────────────────────
const STUDIO_WORKS_BY_ID_QUERY = `
query ($id: Int) {
  Studio(id: $id) {
    id name
    media(sort: POPULARITY_DESC, page: 1, perPage: 24, isMain: true) {
      nodes {
        id
        type
        title { romaji english }
        coverImage { large medium }
        averageScore
        format
        episodes
        seasonYear
        startDate { year }
      }
    }
  }
}`;

const STUDIO_WORKS_BY_NAME_QUERY = `
query ($search: String) {
  Studio(search: $search) {
    id name
    media(sort: POPULARITY_DESC, page: 1, perPage: 24, isMain: true) {
      nodes {
        id
        type
        title { romaji english }
        coverImage { large medium }
        averageScore
        format
        episodes
        seasonYear
        startDate { year }
      }
    }
  }
}`;

const STAFF_MANGA_WORKS_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 5) {
    staff(search: $search, sort: FAVOURITES_DESC) {
      id
      name { full native }
      image { large medium }
      staffMedia(type: MANGA, sort: POPULARITY_DESC, page: 1, perPage: 20) {
        nodes {
          id
          type
          title { romaji english }
          coverImage { large medium }
          averageScore
          format
          chapters
          volumes
          startDate { year }
        }
      }
    }
  }
}`;

router.get("/discover/creator-works", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`creator_works:${ip}`, 60, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });
    return;
  }

  const mode = String(req.query.mode || "studio").toLowerCase() === "author" ? "author" : "studio";
  const studioId = Number(req.query.studioId) || 0;
  const name = String(req.query.name || "").trim().slice(0, 120);

  if (mode === "studio" && !studioId && !name) {
    res.status(400).json({ error: "اسم أو معرّف الاستوديو مطلوب" });
    return;
  }
  if (mode === "author" && !name) {
    res.status(400).json({ error: "اسم المؤلف مطلوب" });
    return;
  }

  const cacheKey = `${mode}:${studioId || name.toLowerCase()}`;
  const cached = cacheGet(creatorWorksCache, cacheKey);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(cached);
    return;
  }

  try {
    if (mode === "studio") {
      const data = studioId > 0
        ? await fetchAniListGraphQL(STUDIO_WORKS_BY_ID_QUERY, { id: studioId })
        : await fetchAniListGraphQL(STUDIO_WORKS_BY_NAME_QUERY, { search: name });
      const studio = data?.Studio;
      const nodes = Array.isArray(studio?.media?.nodes) ? studio.media.nodes : [];
      const works = nodes
        .filter((m: any) => m && m.id && m.type === "ANIME")
        .map((m: any) => ({
          id: String(m.id),
          mediaType: "anime",
          title: m.title?.english || m.title?.romaji || "",
          romaji: m.title?.romaji || "",
          cover: m.coverImage?.large || m.coverImage?.medium || "",
          score: m.averageScore ?? null,
          format: m.format || null,
          episodes: m.episodes ?? null,
          year: m.seasonYear || m.startDate?.year || null,
        }));
      const payload = {
        mode: "studio",
        creatorName: studio?.name || name,
        creatorImage: null,
        works,
      };
      if (works.length > 0) cacheSet(creatorWorksCache, cacheKey, payload, CREATOR_WORKS_TTL_MS, 300);
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.json(payload);
      return;
    }

    // Author / Artist mode: query AniList Page.staff with clean candidate fallbacks
    const primaryName = name.split(/[,/|()]/)[0].trim() || name;
    const candidates = [primaryName];
    if (/o|ro/i.test(primaryName)) {
      candidates.push(primaryName.replace(/ro/gi, "rou"));
    }
    const tokens = primaryName.split(/\s+/).filter((t) => t.length >= 3);
    if (tokens.length >= 2) {
      candidates.push(`${tokens[tokens.length - 1]} ${tokens[0]}`);
      candidates.push(tokens[tokens.length - 1]);
    }
    let staff: any = null;
    for (const candidate of Array.from(new Set(candidates))) {
      const data = await fetchAniListGraphQL(STAFF_MANGA_WORKS_QUERY, { search: candidate });
      const list = Array.isArray(data?.Page?.staff) ? data.Page.staff : [];
      const best = list.find((s: any) => Array.isArray(s?.staffMedia?.nodes) && s.staffMedia.nodes.length > 0) || list[0];
      if (best) {
        staff = best;
        break;
      }
    }
    const nodes = Array.isArray(staff?.staffMedia?.nodes) ? staff.staffMedia.nodes : [];
    const seen = new Set<string>();
    const works = nodes
      .filter((m: any) => {
        if (!m || !m.id) return false;
        const k = String(m.id);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((m: any) => ({
        id: String(m.id),
        mediaType: "manga",
        title: m.title?.english || m.title?.romaji || "",
        romaji: m.title?.romaji || "",
        cover: m.coverImage?.large || m.coverImage?.medium || "",
        score: m.averageScore ?? null,
        format: m.format || "MANGA",
        chapters: m.chapters ?? null,
        year: m.startDate?.year || null,
      }));
    const payload = {
      mode: "author",
      creatorName: staff?.name?.full || name,
      creatorImage: staff?.image?.large || staff?.image?.medium || null,
      works,
    };
    if (works.length > 0) cacheSet(creatorWorksCache, cacheKey, payload, CREATOR_WORKS_TTL_MS, 300);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(payload);
  } catch (err) {
    console.error("[publicProfile] creator-works error:", err);
    res.status(500).json({ error: "تعذّر جلب أعمال المبدع" });
  }
});

// ── 4. Character Search for Top 5 Shelf (cached 6 hours) ──────────────────────
const CHARACTER_SEARCH_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 16) {
    characters(search: $search, sort: FAVOURITES_DESC) {
      id
      name { full native }
      image { large medium }
      media(page: 1, perPage: 1, sort: POPULARITY_DESC) {
        nodes { title { english romaji } }
      }
    }
  }
}`;

router.get("/discover/characters", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`char_search:${ip}`, 60, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });
    return;
  }
  const q = String(req.query.q || "").trim().slice(0, 80);
  if (q.length < 2) {
    res.json({ characters: [] });
    return;
  }

  const key = q.toLowerCase();
  const cached = cacheGet(charSearchCache, key);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json({ characters: cached });
    return;
  }

  const data = await fetchAniListGraphQL(CHARACTER_SEARCH_QUERY, { search: q });
  const rawChars = Array.isArray(data?.Page?.characters) ? data.Page.characters : [];
  const characters = rawChars
    .filter((c: any) => c && c.id && c.name?.full)
    .map((c: any) => ({
      id: String(c.id),
      name: c.name.full,
      image: c.image?.large || c.image?.medium || "",
      mediaTitle: c.media?.nodes?.[0]?.title?.english || c.media?.nodes?.[0]?.title?.romaji || "",
    }));

  if (characters.length > 0) cacheSet(charSearchCache, key, characters, CHAR_SEARCH_TTL_MS, 250);
  res.setHeader("Cache-Control", "public, max-age=1800");
  res.json({ characters });
});

export default router;
