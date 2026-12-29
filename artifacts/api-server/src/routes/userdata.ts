import { Router, type Request, type Response } from "express";
import { sbSelect, sbSelectAll, sbCount, sbInsert, sbUpsert, sbDelete, sbPatch } from "../lib/supabaseClient.js";
import { getMobileUserId, getMobileUserAuth, getRequestAppScope } from "../lib/security.js";
import { scopedTable, type AppScope } from "../lib/accountScope.js";
import { invalidateLeaderboardCache } from "./leaderboard.js";

const router = Router();

function getScope(req: Request): AppScope {
  const auth = getMobileUserAuth(req);
  if (auth) return auth.scope;
  const sess = (req.session as any)?.appScope;
  if (sess === "film" || sess === "anime") return sess;
  return getRequestAppScope(req);
}

function getUserId(req: Request): string | null {
  // A mobile user token is the account identity. Prefer it over a stale
  // session cookie so a reused WebView cannot write to the previous account.
  const mobileUserId = getMobileUserId(req);
  if (mobileUserId) return mobileUserId;
  return (
    (req.session as any)?.userId ||
    (req.session as any)?.emailUserId ||
    null
  );
}

/* ═══════════════════════════════════════════
   WATCH HISTORY
═══════════════════════════════════════════ */

const NOVA_META_DELIMITER = "#__nova_meta__=";

interface PackedHistoryMeta {
  animeType?: string;
  position?: number;
  duration?: number;
  totalEps?: number;
  titleAr?: string;
  english?: string;
}

function packHistoryCover(
  rawCover: string | null | undefined,
  fullAnimeType: string,
  extra: Omit<PackedHistoryMeta, "animeType">,
): string | null {
  const cleanCover = String(rawCover || "").split(NOVA_META_DELIMITER)[0] || "";
  const meta: PackedHistoryMeta = {};
  if (fullAnimeType && fullAnimeType !== "anime") meta.animeType = fullAnimeType;
  if (typeof extra.position === "number" && extra.position > 0) meta.position = Math.floor(extra.position);
  if (typeof extra.duration === "number" && extra.duration > 0) meta.duration = Math.floor(extra.duration);
  if (typeof extra.totalEps === "number" && extra.totalEps > 0) meta.totalEps = extra.totalEps;
  if (typeof extra.titleAr === "string" && extra.titleAr.trim()) meta.titleAr = extra.titleAr.trim();
  if (typeof extra.english === "string" && extra.english.trim()) meta.english = extra.english.trim();
  if (Object.keys(meta).length === 0) return cleanCover || null;
  return `${cleanCover}${NOVA_META_DELIMITER}${encodeURIComponent(JSON.stringify(meta))}`;
}

function unpackHistoryRow(row: any): any {
  if (!row || typeof row !== "object") return row;
  const rawCover = typeof row.anime_cover === "string" ? row.anime_cover : "";
  let cleanCover = rawCover;
  let meta: PackedHistoryMeta = {};
  const idx = rawCover.indexOf(NOVA_META_DELIMITER);
  if (idx !== -1) {
    cleanCover = rawCover.slice(0, idx);
    try {
      meta = JSON.parse(decodeURIComponent(rawCover.slice(idx + NOVA_META_DELIMITER.length))) || {};
    } catch {}
  }
  const resolvedType = meta.animeType || row.anime_type || "anime";
  const resolvedTitle = row.anime_title || "";
  return {
    ...row,
    anime_cover: cleanCover || null,
    anime_type: resolvedType,
    position: meta.position ?? row.position ?? undefined,
    duration: meta.duration ?? row.duration ?? undefined,
    total_eps: meta.totalEps ?? row.total_eps ?? undefined,
    title_ar: meta.titleAr ?? row.title_ar ?? undefined,
    english_title: meta.english ?? row.english_title ?? resolvedTitle,
    // CamelCase aliases for web db.ts compatibility
    animeId: row.anime_id,
    animeTitle: resolvedTitle,
    animeCover: cleanCover || null,
    animeType: resolvedType,
    episodeNumber: row.episode_number,
    seasonNumber: row.season_number,
    watchedAt: row.watched_at,
    totalEps: meta.totalEps ?? row.total_eps ?? undefined,
    titleAr: meta.titleAr ?? row.title_ar ?? undefined,
    english: meta.english ?? row.english_title ?? resolvedTitle,
  };
}

router.get("/user/history", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });
  try {
    const limit  = Math.min(Number(req.query.limit) || 100, 150);
    const offset = Number(req.query.offset) || 0;
    const rows = await sbSelect(scopedTable(scope, "watch_history"),
      { user_id: `eq.${userId}`, order: "watched_at.desc" },
      { limit: Math.min((limit + offset) * 3, 300), strict: true },
    );
    const unpacked = rows.map(unpackHistoryRow);
    // Deduplicate by (anime_id, episode_number, season_number) keeping the newest first
    const seen = new Set<string>();
    const deduped = unpacked.filter((r: any) => {
      const key = `${r.anime_id}:${r.episode_number}:${r.season_number || 1}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    res.setHeader("Cache-Control", "no-store");
    return res.json({ history: deduped.slice(offset, offset + limit) });
  } catch (err) {
    console.error("[userdata] history GET:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.post("/user/history", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });
  try {
    const {
      animeId, animeTitle, animeCover, animeType, episodeNumber, seasonNumber,
      tmdbId, mediaType, position, duration, totalEps, titleAr, english,
    } = req.body;
    if (!animeId || !episodeNumber) return res.status(400).json({ error: "animeId و episodeNumber مطلوبان" });
    const season = Number(seasonNumber) || 1;
    const fullAnimeType = String(animeType || "anime").trim() || "anime";
    // Supabase watch_history.anime_type is VARCHAR(16); keep column <= 16 chars
    // and store full composite type + progress metadata in packed anime_cover.
    const shortAnimeType = fullAnimeType.split(":")[0].slice(0, 16) || "anime";
    const packedCover = packHistoryCover(animeCover, fullAnimeType, {
      position: Number(position) || undefined,
      duration: Number(duration) || undefined,
      totalEps: Number(totalEps) || undefined,
      titleAr: typeof titleAr === "string" ? titleAr : undefined,
      english: typeof english === "string" ? english : undefined,
    });
    const safeMediaType = mediaType ? String(mediaType).slice(0, 8) : null;

    // أدرج السجل الجديد أولاً قبل حذف القديم لضمان عدم ضياع السجل عند أي خطأ شبكي
    const row = await sbInsert(scopedTable(scope, "watch_history"), {
      user_id:        userId,
      anime_id:       Number(animeId),
      anime_title:    animeTitle || null,
      anime_cover:    packedCover,
      anime_type:     shortAnimeType,
      episode_number: Number(episodeNumber),
      season_number:  season,
      tmdb_id:        tmdbId ? String(tmdbId).slice(0, 32) : null,
      ...(safeMediaType ? { media_type: safeMediaType } : {}),
    });
    if (!row) {
      return res.status(500).json({ error: "تعذر حفظ سجل المشاهدة" });
    }
    if (row.id) {
      await sbDelete(scopedTable(scope, "watch_history"), {
        user_id:        `eq.${userId}`,
        anime_id:       `eq.${Number(animeId)}`,
        episode_number: `eq.${Number(episodeNumber)}`,
        season_number:  `eq.${season}`,
        id:             `neq.${row.id}`,
      }).catch(() => {});
    }
    invalidateLeaderboardCache(scope);
    return res.status(201).json({ entry: unpackHistoryRow(row) });
  } catch (err) {
    console.error("[userdata] history POST:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.delete("/user/history/:id", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    await sbDelete(scopedTable(scope, "watch_history"), { id: `eq.${req.params.id}`, user_id: `eq.${userId}` });
    invalidateLeaderboardCache(scope);
    return res.json({ ok: true });
  } catch (err) {
    console.error("[userdata] history DELETE:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

// Mobile history is displayed and removed by anime, not by the database row id.
// Keep this separate from /user/history/:id so the UUID row-delete endpoint
// remains backwards compatible with existing clients.
router.delete("/user/history/anime/:animeId", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  const animeId = Number(req.params.animeId);
  if (!Number.isInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ error: "animeId غير صالح" });
  }
  try {
    await sbDelete(scopedTable(scope, "watch_history"), {
      user_id: `eq.${userId}`,
      anime_id: `eq.${animeId}`,
    });
    invalidateLeaderboardCache(scope);
    return res.json({ ok: true });
  } catch (err) {
    console.error("[userdata] history DELETE anime:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.delete("/user/history", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    await sbDelete(scopedTable(scope, "watch_history"), { user_id: `eq.${userId}` });
    invalidateLeaderboardCache(scope);
    return res.json({ ok: true });
  } catch (err) {
    console.error("[userdata] history DELETE all:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ═══════════════════════════════════════════
   FAVORITES
═══════════════════════════════════════════ */

const VALID_WATCHLIST_STATUSES = new Set([
  "watching",
  "plan_to_watch",
  "completed",
  "on_hold",
  "dropped",
]);

function normalizeWatchStatus(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().toLowerCase();
  return VALID_WATCHLIST_STATUSES.has(cleaned) ? cleaned : undefined;
}

interface PackedFavoriteMeta {
  animeType?: string;
  titleAr?: string;
  english?: string;
  episodes?: number | null;
  score?: number | null;
  startYear?: number | null;
  watchStatus?: string;
}

function extractPackedFavoriteMeta(rawCover: string | null | undefined): { cleanCover: string; meta: PackedFavoriteMeta } {
  const raw = typeof rawCover === "string" ? rawCover : "";
  const idx = raw.indexOf(NOVA_META_DELIMITER);
  if (idx === -1) return { cleanCover: raw, meta: {} };
  let meta: PackedFavoriteMeta = {};
  try {
    meta = JSON.parse(decodeURIComponent(raw.slice(idx + NOVA_META_DELIMITER.length))) || {};
  } catch {}
  return { cleanCover: raw.slice(0, idx), meta };
}

function packFavoriteCover(
  rawCover: string | null | undefined,
  fullAnimeType: string,
  meta: PackedFavoriteMeta,
): string | null {
  const cleanCover = typeof rawCover === "string" ? rawCover.split(NOVA_META_DELIMITER)[0] : "";
  const payload: PackedFavoriteMeta = {};
  if (fullAnimeType && fullAnimeType !== "anime") payload.animeType = fullAnimeType;
  if (meta.titleAr) payload.titleAr = meta.titleAr;
  if (meta.english) payload.english = meta.english;
  if (meta.episodes != null && Number.isFinite(Number(meta.episodes))) payload.episodes = Number(meta.episodes);
  if (meta.score != null && Number.isFinite(Number(meta.score))) payload.score = Number(meta.score);
  if (meta.startYear != null && Number.isFinite(Number(meta.startYear))) payload.startYear = Number(meta.startYear);
  const ws = normalizeWatchStatus(meta.watchStatus);
  if (ws) payload.watchStatus = ws;
  if (Object.keys(payload).length === 0) return cleanCover || null;
  return `${cleanCover}${NOVA_META_DELIMITER}${encodeURIComponent(JSON.stringify(payload))}`;
}

function unpackFavoriteRow(row: any): any {
  if (!row || typeof row !== "object") return row;
  const { cleanCover, meta } = extractPackedFavoriteMeta(row.anime_cover);
  const resolvedType = meta.animeType || row.anime_type || "anime";
  const resolvedWatchStatus = normalizeWatchStatus(meta.watchStatus ?? row.watch_status ?? row.watchStatus);
  return {
    ...row,
    anime_cover: cleanCover || null,
    anime_type: resolvedType,
    title_ar: meta.titleAr ?? row.title_ar ?? undefined,
    english_title: meta.english ?? row.english_title ?? row.anime_title ?? undefined,
    episodes: meta.episodes !== undefined ? meta.episodes : (row.episodes ?? null),
    score: meta.score !== undefined ? meta.score : (row.score ?? null),
    start_year: meta.startYear !== undefined ? meta.startYear : (row.start_year ?? null),
    watch_status: resolvedWatchStatus,
    watchStatus: resolvedWatchStatus,
  };
}

router.get("/user/favorites", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    const rows = await sbSelectAll(scopedTable(scope, "favorites"),
      { user_id: `eq.${userId}`, order: "added_at.desc" },
      { strict: true, maxRows: 5000 },
    );
    res.setHeader("Cache-Control", "no-store");
    return res.json({ favorites: rows.map(unpackFavoriteRow) });
  } catch (err) {
    console.error("[userdata] favorites GET:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.get("/user/favorites/ids", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.json({ ids: [] });

  try {
    const rows = await sbSelectAll(scopedTable(scope, "favorites"),
      { user_id: `eq.${userId}`, order: "added_at.desc" },
      { strict: true, maxRows: 5000 },
    );
    res.setHeader("Cache-Control", "no-store");
    const statuses: Record<number, string> = {};
    for (const r of rows) {
      const unpacked = unpackFavoriteRow(r);
      if (unpacked?.anime_id && unpacked?.watchStatus) {
        statuses[Number(unpacked.anime_id)] = unpacked.watchStatus;
      }
    }
    return res.json({ ids: rows.map((r: any) => r.anime_id), statuses });
  } catch (err) {
    console.error("[userdata] favorites/ids GET:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.post("/user/favorites", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    const {
      animeId, animeTitle, animeCover, animeType, tmdbId, mediaType,
      titleAr, english, episodes, score, startYear, watchStatus, watch_status,
    } = req.body;
    if (!animeId) return res.status(400).json({ error: "animeId مطلوب" });

    const incomingWatchStatus = normalizeWatchStatus(watchStatus ?? watch_status);
    const fullType = String(animeType || "anime").trim() || "anime";
    // Keep favorites.anime_type safely <= 16 chars (Postgres VARCHAR(16)) while
    // storing rich routing/display metadata inside anime_cover!
    const shortType = fullType.startsWith("fav:")
      ? (fullType.split(":")[1] || "anime").slice(0, 16)
      : fullType.split(":")[0].slice(0, 16) || "anime";

    const existing = await sbSelect(scopedTable(scope, "favorites"), {
      user_id:  `eq.${userId}`,
      anime_id: `eq.${Number(animeId)}`,
    }, { limit: 1 });

    if (existing.length > 0) {
      const prevUnpacked = extractPackedFavoriteMeta(existing[0].anime_cover);
      const mergedFullType = animeType ? fullType : (prevUnpacked.meta.animeType || existing[0].anime_type || "anime");
      const mergedShortType = mergedFullType.startsWith("fav:")
        ? (mergedFullType.split(":")[1] || "anime").slice(0, 16)
        : mergedFullType.split(":")[0].slice(0, 16) || "anime";
      const mergedCover = packFavoriteCover(animeCover || prevUnpacked.cleanCover, mergedFullType, {
        titleAr: titleAr ? String(titleAr).slice(0, 160) : prevUnpacked.meta.titleAr,
        english: english ? String(english).slice(0, 160) : prevUnpacked.meta.english,
        episodes: episodes == null ? prevUnpacked.meta.episodes : Number(episodes),
        score: score == null ? prevUnpacked.meta.score : Number(score),
        startYear: startYear == null ? prevUnpacked.meta.startYear : Number(startYear),
        watchStatus: incomingWatchStatus ?? prevUnpacked.meta.watchStatus,
      });
      const updated = await sbPatch(scopedTable(scope, "favorites"), {
        user_id:  `eq.${userId}`,
        anime_id: `eq.${Number(animeId)}`,
      }, {
        anime_title: animeTitle || existing[0].anime_title || null,
        anime_cover: mergedCover ?? existing[0].anime_cover ?? null,
        anime_type:  mergedShortType,
      }).catch(() => null);
      const rowOut = Array.isArray(updated) ? updated[0] : (updated || existing[0]);
      return res.status(201).json({ entry: unpackFavoriteRow(rowOut), already: true });
    }

    const packedCover = packFavoriteCover(animeCover, fullType, {
      titleAr: titleAr ? String(titleAr).slice(0, 160) : undefined,
      english: english ? String(english).slice(0, 160) : undefined,
      episodes: episodes == null ? undefined : Number(episodes),
      score: score == null ? undefined : Number(score),
      startYear: startYear == null ? undefined : Number(startYear),
      watchStatus: incomingWatchStatus,
    });

    const row = await sbInsert(scopedTable(scope, "favorites"), {
      user_id:     userId,
      anime_id:    Number(animeId),
      anime_title: animeTitle || null,
      anime_cover: packedCover,
      anime_type:  shortType,
      tmdb_id:     tmdbId ? String(tmdbId).slice(0, 32) : null,
      media_type:  mediaType ? String(mediaType).slice(0, 16) : null,
    });

    return res.status(201).json({ entry: unpackFavoriteRow(row) || null, already: false });
  } catch (err) {
    console.error("[userdata] favorites POST:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.patch("/user/favorites/:animeId", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    const animeId = Number(req.params.animeId);
    const incomingWatchStatus = normalizeWatchStatus(req.body?.watchStatus ?? req.body?.watch_status);
    if (!animeId || !incomingWatchStatus) {
      return res.status(400).json({ error: "animeId و watchStatus مطلوبان" });
    }
    const existing = await sbSelect(scopedTable(scope, "favorites"), {
      user_id: `eq.${userId}`,
      anime_id: `eq.${animeId}`,
    }, { limit: 1 });
    if (existing.length === 0) {
      return res.status(404).json({ error: "غير موجود في قائمتك" });
    }
    const prev = extractPackedFavoriteMeta(existing[0].anime_cover);
    const fullType = prev.meta.animeType || existing[0].anime_type || "anime";
    const mergedCover = packFavoriteCover(prev.cleanCover, fullType, {
      ...prev.meta,
      watchStatus: incomingWatchStatus,
    });
    const updated = await sbPatch(scopedTable(scope, "favorites"), {
      user_id: `eq.${userId}`,
      anime_id: `eq.${animeId}`,
    }, {
      anime_cover: mergedCover,
    });
    const rowOut = Array.isArray(updated) ? updated[0] : (updated || existing[0]);
    return res.json({ entry: unpackFavoriteRow(rowOut) });
  } catch (err) {
    console.error("[userdata] favorites PATCH:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.delete("/user/favorites/:animeId", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    await sbDelete(scopedTable(scope, "favorites"), {
      user_id:  `eq.${userId}`,
      anime_id: `eq.${Number(req.params.animeId)}`,
    });
    return res.json({ ok: true });
  } catch (err) {
    console.error("[userdata] favorites DELETE:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ═══════════════════════════════════════════
   WATCH PROGRESS
═══════════════════════════════════════════ */

router.get("/user/progress/all", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.json({ progress: [] });

  try {
    const rows = await sbSelectAll(scopedTable(scope, "watch_progress"),
      { user_id: `eq.${userId}`, order: "updated_at.desc" },
      { maxRows: 5000 },
    );
    return res.json({ progress: rows });
  } catch (err) {
    console.error("[userdata] progress/all GET:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.get("/user/progress/:animeId/:ep", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.json({ progress: null });

  try {
    const animeId = Number(req.params.animeId);
    const ep      = Number(req.params.ep);
    const season  = Number(req.query.season) || 1;

    const rows = await sbSelect(scopedTable(scope, "watch_progress"), {
      user_id:        `eq.${userId}`,
      anime_id:       `eq.${animeId}`,
      episode_number: `eq.${ep}`,
      season_number:  `eq.${season}`,
    }, { limit: 1 });

    return res.json({ progress: rows[0] || null });
  } catch (err) {
    console.error("[userdata] progress GET:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.post("/user/progress", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    const { animeId, animeType, episodeNumber, seasonNumber, tmdbId, progressSeconds, durationSeconds } = req.body;
    if (!animeId || progressSeconds == null) return res.status(400).json({ error: "animeId و progressSeconds مطلوبان" });

    const ep     = Number(episodeNumber) || 1;
    const season = Number(seasonNumber) || 1;

    const row = await sbUpsert(scopedTable(scope, "watch_progress"), {
      user_id:          userId,
      anime_id:         Number(animeId),
      anime_type:       String(animeType || "anime").split(":")[0].slice(0, 16) || "anime",
      episode_number:   ep,
      season_number:    season,
      tmdb_id:          tmdbId ? String(tmdbId) : null,
      progress_seconds: Number(progressSeconds),
      duration_seconds: Number(durationSeconds) || 0,
      updated_at:       new Date().toISOString(),
    }, "user_id,anime_id,episode_number,season_number");

    return res.status(201).json({ entry: row });
  } catch (err) {
    console.error("[userdata] progress POST:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

router.get("/user/continue-watching", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.json([]);

  try {
    const rows = await sbSelect(scopedTable(scope, "watch_progress"),
      { user_id: `eq.${userId}`, order: "updated_at.desc" },
      { limit: 20 },
    );

    const active = rows.filter((r: any) =>
      (r.progress_seconds || 0) > 30 &&
      (r.duration_seconds === 0 || (r.progress_seconds || 0) < ((r.duration_seconds ?? 0) * 0.95))
    );

    return res.json(active);
  } catch (err) {
    console.error("[userdata] continue-watching:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ═══════════════════════════════════════════
   USER STATS
═══════════════════════════════════════════ */

router.get("/user/stats", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const scope = getScope(req);
  if (!userId) return res.json({ watchedCount: 0, favoritesCount: 0, progressCount: 0 });

  try {
    const [watchedCount, favoritesCount, progressCount] = await Promise.all([
      sbCount(scopedTable(scope, "watch_history"),  { user_id: `eq.${userId}` }),
      sbCount(scopedTable(scope, "favorites"),      { user_id: `eq.${userId}` }),
      sbCount(scopedTable(scope, "watch_progress"), { user_id: `eq.${userId}` }),
    ]);

    return res.json({
      watchedCount,
      favoritesCount,
      progressCount,
    });
  } catch (err) {
    console.error("[userdata] stats:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

export default router;
