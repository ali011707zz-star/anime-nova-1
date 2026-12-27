import { Router, type Request, type Response } from "express";
import { sbSelect, sbSelectAll, sbUpsert } from "../lib/supabaseClient.js";
import { checkRateLimit, getClientIp, getMobileUserAuth, getMobileUserId, getRequestAppScope, type AppScope } from "../lib/security.js";
import { scopedTable, usersTable } from "../lib/accountScope.js";
import {
  FILM_LEADERBOARD_RANKS,
  LEADERBOARD_RANKS,
  MANGA_LEADERBOARD_RANKS,
  computeLeaderboard,
  computeMangaLeaderboard,
  buildSelfRankPayload,
} from "../lib/leaderboardLogic.mjs";

const router = Router();
const CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes — fresh rankings with minimal Supabase load
const MANUAL_REFRESH_COOLDOWN_MS = 15 * 1000; // 15s per-scope guard for ?refresh=1
const MAX_STORED_CHAPTERS_PER_USER = 5000;

interface RankedPair {
  allTime: { entries: any[]; fullRanked: any[] };
  weekly: { entries: any[]; fullRanked: any[] };
}

interface CachedSnapshot {
  computedAt: number;
  watch: RankedPair;
  manga: RankedPair;
  userMap: Map<string, any>;
}

// Separate cache per account scope: film reads film_* tables + film_public_prefs
// only, anime keeps its existing tables/keys. Nothing crosses scopes.
const cachedSnapshots: Record<AppScope, CachedSnapshot | null> = { anime: null, film: null };
const inflightRefreshes: Record<AppScope, Promise<CachedSnapshot> | null> = { anime: null, film: null };
const lastManualRefreshAt: Record<AppScope, number> = { anime: 0, film: 0 };

export function invalidateLeaderboardCache(scope?: AppScope): void {
  if (scope) {
    cachedSnapshots[scope] = null;
  } else {
    cachedSnapshots.anime = null;
    cachedSnapshots.film = null;
  }
}

function getScope(req: Request): AppScope {
  return getMobileUserAuth(req)?.scope || ((req.session as any)?.appScope === "film" ? "film" : getRequestAppScope(req));
}

function getAuthUserId(req: Request): string | null {
  const mobileUserId = getMobileUserId(req);
  if (mobileUserId) return mobileUserId;
  return (req.session as any)?.userId || (req.session as any)?.emailUserId || null;
}

async function computeFreshSnapshot(scope: AppScope): Promise<CachedSnapshot> {
  const isFilm = scope === "film";
  const prefsPrefix = isFilm ? "film_public_prefs:" : "user_public_prefs:";
  const [historyRows, users, prefsRows, mangaConfigRows] = await Promise.all([
    sbSelectAll(
      scopedTable(scope, "watch_history"),
      { order: "watched_at.desc" },
      {
        select: "user_id,anime_id,anime_type,season_number,episode_number,anime_cover,watched_at",
        maxRows: 60000,
        pageSize: 1000,
      },
    ).catch((err) => {
      console.warn("[leaderboard] watch_history fetch warn:", err?.message || err);
      return [] as any[];
    }),
    sbSelectAll(
      usersTable(scope),
      {},
      {
        select: "id,display_name,username,profile_image_url,profile_image_custom,avatar_color",
        maxRows: 10000,
        pageSize: 1000,
      },
    ).catch((err) => {
      console.warn("[leaderboard] users fetch warn:", err?.message || err);
      return [] as any[];
    }),
    sbSelectAll(
      "app_config",
      { key: `like.${prefsPrefix}%` },
      {
        select: "key,value",
        maxRows: 5000,
        pageSize: 1000,
      },
    ).catch(() => [] as any[]),
    isFilm ? Promise.resolve([] as any[]) : sbSelectAll(
      "app_config",
      { key: "like.user_manga_reads:%" },
      {
        select: "key,value",
        maxRows: 5000,
        pageSize: 1000,
      },
    ).catch(() => [] as any[]),
  ]);

  const hiddenUserIds = new Set<string>();
  for (const row of prefsRows || []) {
    const key = String(row?.key || "");
    if (!key.startsWith(prefsPrefix)) continue;
    const uid = key.slice(prefsPrefix.length);
    try {
      const parsed = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
      if (parsed && parsed.isPublic === false) {
        hiddenUserIds.add(uid);
      }
    } catch {}
  }

  const nowMs = Date.now();
  const computedWatch = computeLeaderboard({
    historyRows,
    users,
    hiddenUserIds,
    nowMs,
    limit: 50,
    ranksList: isFilm ? FILM_LEADERBOARD_RANKS : LEADERBOARD_RANKS,
  });
  const emptyPair: RankedPair = {
    allTime: { entries: [], fullRanked: [] },
    weekly: { entries: [], fullRanked: [] },
  };
  const computedManga = isFilm
    ? emptyPair
    : computeMangaLeaderboard({
        mangaConfigRows,
        users,
        hiddenUserIds,
        nowMs,
        limit: 50,
      });

  const userMap = new Map<string, any>();
  for (const u of users || []) {
    if (u?.id) userMap.set(String(u.id), u);
  }

  const snapshot: CachedSnapshot = {
    computedAt: nowMs,
    watch: computedWatch,
    manga: computedManga,
    userMap,
  };
  cachedSnapshots[scope] = snapshot;
  return snapshot;
}

async function getLeaderboardSnapshot(scope: AppScope, forceRefresh = false): Promise<CachedSnapshot> {
  const cached = cachedSnapshots[scope];
  if (!forceRefresh && cached && Date.now() - cached.computedAt < CACHE_TTL_MS) {
    return cached;
  }
  if (!inflightRefreshes[scope]) {
    inflightRefreshes[scope] = computeFreshSnapshot(scope).finally(() => {
      inflightRefreshes[scope] = null;
    });
  }
  return inflightRefreshes[scope] as Promise<CachedSnapshot>;
}

function sanitizeChapterCompositeKey(mangaId: unknown, chapterKey: unknown): string | null {
  const m = String(mangaId || "").trim().slice(0, 120);
  const c = String(chapterKey || "").trim().slice(0, 120);
  if (!m || !c) return null;
  return `${m}:${c}`;
}

/**
 * POST /api/leaderboard/manga-read
 * Records one or more uniquely read Manga/Manhwa chapters for the authenticated user
 * into app_config (`user_manga_reads:<userId>`) so they compete on the Manga Leaderboard
 * without polluting video watch_history.
 */
router.post("/leaderboard/manga-read", async (req: Request, res: Response) => {
  if (getScope(req) === "film") return res.status(403).json({ ok: false, error: "فئة المانجا غير متاحة في نوفا فيلم" });
  const authUid = getAuthUserId(req);
  if (!authUid) {
    return res.status(401).json({ ok: false, error: "يجب تسجيل الدخول لتسجيل فصول القراءة" });
  }
  const allowed = checkRateLimit(`leaderboard:manga-read:${authUid}`, 120, 60_000);
  if (!allowed) {
    return res.status(429).json({ ok: false, error: "طلبات كثيرة جداً، حاول بعد قليل" });
  }

  try {
    const now = Date.now();
    const incoming: Array<{ key: string; ts: number }> = [];

    if (Array.isArray(req.body?.chapters)) {
      for (const item of req.body.chapters.slice(0, 2000)) {
        const comp = sanitizeChapterCompositeKey(item?.mangaId, item?.chapterKey);
        if (!comp) continue;
        const rawTs = Number(item?.readAt);
        // Preserve verified timestamps; store 0 for legacy batch chapters without readAt
        // so historical reads count accurately all-time without hitting the hourly burst cap
        // or falsely inflating the weekly leaderboard.
        const ts = Number.isFinite(rawTs) && rawTs > 1_577_836_800_000 && rawTs <= now + 60_000 ? rawTs : 0;
        incoming.push({ key: comp, ts });
      }
    } else {
      const comp = sanitizeChapterCompositeKey(req.body?.mangaId, req.body?.chapterKey);
      if (comp) {
        incoming.push({ key: comp, ts: now });
      }
    }

    if (incoming.length === 0) {
      return res.status(400).json({ ok: false, error: "بيانات الفصل غير صالحة" });
    }

    const cfgKey = `user_manga_reads:${authUid}`;
    const existingRows = await sbSelect(
      "app_config",
      { key: `eq.${cfgKey}` },
      { select: "key,value", limit: 1 },
    ).catch(() => []);

    let chaptersMap: Record<string, number> = {};
    if (existingRows?.[0]?.value) {
      try {
        const parsed =
          typeof existingRows[0].value === "string"
            ? JSON.parse(existingRows[0].value)
            : existingRows[0].value;
        if (parsed?.chapters && typeof parsed.chapters === "object") {
          chaptersMap = { ...parsed.chapters };
        }
      } catch {}
    }

    let addedCount = 0;
    for (const item of incoming) {
      if (!(item.key in chaptersMap)) {
        chaptersMap[item.key] = item.ts;
        addedCount++;
      }
    }

    if (addedCount > 0) {
      // Cap total stored keys to keep JSON row compact
      const entries = Object.entries(chaptersMap);
      if (entries.length > MAX_STORED_CHAPTERS_PER_USER) {
        entries.sort((a, b) => Number(b[1]) - Number(a[1]));
        chaptersMap = Object.fromEntries(entries.slice(0, MAX_STORED_CHAPTERS_PER_USER));
      }
      await sbUpsert(
        "app_config",
        {
          key: cfgKey,
          value: JSON.stringify({
            chapters: chaptersMap,
            count: Object.keys(chaptersMap).length,
            updatedAt: now,
          }),
        },
        "key",
      );
      // Always invalidate cached leaderboard snapshot when new chapters are recorded
      cachedSnapshots.anime = null;
    }

    return res.json({
      ok: true,
      added: addedCount,
      totalChapters: Object.keys(chaptersMap).length,
    });
  } catch (err: any) {
    console.error("[leaderboard] manga-read POST error:", err?.message || err);
    return res.status(500).json({ ok: false, error: "تعذر حفظ تقدم القراءة" });
  }
});

/**
 * GET /api/leaderboard/manga-reads
 * Returns the authenticated user's recorded manga/manhwa chapters so they can
 * inspect and delete unwanted entries directly from the Library History tab.
 */
router.get("/leaderboard/manga-reads", async (req: Request, res: Response) => {
  if (getScope(req) === "film") return res.status(403).json({ ok: false, error: "فئة المانجا غير متاحة في نوفا فيلم" });
  const authUid = getAuthUserId(req);
  if (!authUid) {
    return res.status(401).json({ ok: false, error: "يجب تسجيل الدخول لعرض سجل المانجا" });
  }
  const allowed = checkRateLimit(`leaderboard:manga-reads-get:${authUid}`, 60, 60_000);
  if (!allowed) {
    return res.status(429).json({ ok: false, error: "طلبات كثيرة جداً، حاول بعد قليل" });
  }
  try {
    const cfgKey = `user_manga_reads:${authUid}`;
    const existingRows = await sbSelect(
      "app_config",
      { key: `eq.${cfgKey}` },
      { select: "key,value", limit: 1 },
    ).catch(() => []);

    let chaptersMap: Record<string, number> = {};
    if (existingRows?.[0]?.value) {
      try {
        const parsed =
          typeof existingRows[0].value === "string"
            ? JSON.parse(existingRows[0].value)
            : existingRows[0].value;
        if (parsed?.chapters && typeof parsed.chapters === "object") {
          chaptersMap = { ...parsed.chapters };
        }
      } catch {}
    }

    const chapters = Object.entries(chaptersMap)
      .map(([key, ts]) => {
        const sepIdx = key.indexOf("::");
        const mangaId = sepIdx >= 0 ? key.slice(0, sepIdx) : key;
        const chapterKey = sepIdx >= 0 ? key.slice(sepIdx + 2) : "";
        return { key, mangaId, chapterKey, readAt: Number(ts) || 0 };
      })
      .sort((a, b) => b.readAt - a.readAt);

    return res.json({ ok: true, count: chapters.length, chapters });
  } catch (err: any) {
    console.error("[leaderboard] manga-reads GET error:", err?.message || err);
    return res.status(500).json({ ok: false, error: "تعذر تحميل سجل المانجا" });
  }
});

/**
 * DELETE /api/leaderboard/manga-reads
 * Deletes a single manga chapter entry (?key=... or body.key) or clears the
 * entire user_manga_reads record for the authenticated user.
 */
router.delete("/leaderboard/manga-reads", async (req: Request, res: Response) => {
  if (getScope(req) === "film") return res.status(403).json({ ok: false, error: "فئة المانجا غير متاحة في نوفا فيلم" });
  const authUid = getAuthUserId(req);
  if (!authUid) {
    return res.status(401).json({ ok: false, error: "يجب تسجيل الدخول لحذف سجل المانجا" });
  }
  const allowed = checkRateLimit(`leaderboard:manga-reads-del:${authUid}`, 60, 60_000);
  if (!allowed) {
    return res.status(429).json({ ok: false, error: "طلبات كثيرة جداً، حاول بعد قليل" });
  }
  try {
    const cfgKey = `user_manga_reads:${authUid}`;
    const targetKey = String((req.query?.key ?? (req.body as any)?.key ?? "")).trim();
    const now = Date.now();
    let chaptersMap: Record<string, number> = {};

    if (targetKey) {
      const existingRows = await sbSelect(
        "app_config",
        { key: `eq.${cfgKey}` },
        { select: "key,value", limit: 1 },
      ).catch(() => []);
      if (existingRows?.[0]?.value) {
        try {
          const parsed =
            typeof existingRows[0].value === "string"
              ? JSON.parse(existingRows[0].value)
              : existingRows[0].value;
          if (parsed?.chapters && typeof parsed.chapters === "object") {
            chaptersMap = { ...parsed.chapters };
          }
        } catch {}
      }
      delete chaptersMap[targetKey];
    }

    await sbUpsert(
      "app_config",
      {
        key: cfgKey,
        value: JSON.stringify({
          chapters: chaptersMap,
          count: Object.keys(chaptersMap).length,
          updatedAt: now,
        }),
      },
      "key",
    );
    cachedSnapshots.anime = null;

    return res.json({
      ok: true,
      clearedAll: !targetKey,
      totalChapters: Object.keys(chaptersMap).length,
    });
  } catch (err: any) {
    console.error("[leaderboard] manga-reads DELETE error:", err?.message || err);
    return res.status(500).json({ ok: false, error: "تعذر حذف سجل المانجا" });
  }
});

/**
 * GET /api/leaderboard?category=watch|manga&period=all|weekly&limit=50
 */
router.get("/leaderboard", async (req: Request, res: Response) => {
  const scope = getScope(req);
  const ip = getClientIp(req);
  const allowed = checkRateLimit(`leaderboard:${ip}`, 180, 60_000);
  if (!allowed) {
    return res.status(429).json({ ok: false, error: "طلبات كثيرة جداً، حاول بعد لحظات" });
  }

  try {
    const category = scope !== "film" && String(req.query.category || "watch").toLowerCase() === "manga" ? "manga" : "watch";
    const period = String(req.query.period || "all").toLowerCase() === "weekly" ? "weekly" : "all";
    const rawLimit = Number(req.query.limit || 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 5), 50) : 50;

    const wantsRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const nowMs = Date.now();
    const allowForce = wantsRefresh && nowMs - lastManualRefreshAt[scope] >= MANUAL_REFRESH_COOLDOWN_MS;
    if (allowForce) {
      lastManualRefreshAt[scope] = nowMs;
    }
    const snapshot = await getLeaderboardSnapshot(scope, allowForce);
    const categoryData = category === "manga" ? snapshot.manga : snapshot.watch;
    const ranksList = category === "manga" ? MANGA_LEADERBOARD_RANKS : scope === "film" ? FILM_LEADERBOARD_RANKS : LEADERBOARD_RANKS;
    const activeBundle = period === "weekly" ? categoryData.weekly : categoryData.allTime;
    const entries = activeBundle.entries.slice(0, limit);

    const authUid = getAuthUserId(req);
    let myRank: any = null;
    if (authUid) {
      let userRecord = snapshot.userMap.get(String(authUid));
      if (!userRecord) {
        const rows = await sbSelect(
          usersTable(scope),
          { id: `eq.${authUid}` },
          { select: "id,display_name,username,profile_image_url,profile_image_custom,avatar_color", limit: 1 },
        ).catch(() => []);
        userRecord = rows?.[0] || null;
      }
      myRank = buildSelfRankPayload({
        userId: authUid,
        userRecord,
        rankedBundle: activeBundle,
        allTimeBundle: categoryData.allTime,
        ranksList,
      });
    }

    return res.json({
      ok: true,
      scope,
      category,
      period,
      unitLabel: category === "manga" ? "فصل" : scope === "film" ? "حلقة/فيلم" : "حلقة",
      updatedAt: snapshot.computedAt,
      totalRankedUsers: activeBundle.fullRanked.length,
      counts: {
        watchUsers: snapshot.watch.allTime.fullRanked.length,
        mangaUsers: snapshot.manga.allTime.fullRanked.length,
      },
      ranks: ranksList,
      entries,
      myRank,
    });
  } catch (err: any) {
    console.error("[leaderboard] GET error:", err?.message || err);
    return res.status(500).json({ ok: false, error: "تعذر تحميل قائمة أبرز المستخدمين" });
  }
});

export default router;
