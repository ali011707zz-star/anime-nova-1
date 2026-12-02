import { Router, type Request, type Response } from "express";
import { sbSelect, sbSelectAll } from "../lib/supabaseClient.js";
import { checkRateLimit, getClientIp, getMobileUserId } from "../lib/security.js";
import {
  LEADERBOARD_RANKS,
  computeLeaderboard,
  buildSelfRankPayload,
} from "../lib/leaderboardLogic.mjs";

const router = Router();

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes — zero Supabase egress pressure

interface CachedSnapshot {
  computedAt: number;
  allTime: { entries: any[]; fullRanked: any[] };
  weekly: { entries: any[]; fullRanked: any[] };
  userMap: Map<string, any>;
}

let cachedSnapshot: CachedSnapshot | null = null;
let inflightRefresh: Promise<CachedSnapshot> | null = null;

function getAuthUserId(req: Request): string | null {
  const mobileUserId = getMobileUserId(req);
  if (mobileUserId) return mobileUserId;
  return (req.session as any)?.userId || (req.session as any)?.emailUserId || null;
}

async function computeFreshSnapshot(): Promise<CachedSnapshot> {
  const [historyRows, users, prefsRows] = await Promise.all([
    sbSelectAll(
      "watch_history",
      { order: "watched_at.desc" },
      {
        select: "user_id,anime_id,season_number,episode_number,anime_cover,watched_at",
        maxRows: 30000,
        pageSize: 1000,
      },
    ).catch((err) => {
      console.warn("[leaderboard] watch_history fetch warn:", err?.message || err);
      return [] as any[];
    }),
    sbSelectAll(
      "users",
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
      { key: "like.user_public_prefs:%" },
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
    if (!key.startsWith("user_public_prefs:")) continue;
    const uid = key.slice("user_public_prefs:".length);
    try {
      const parsed = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
      if (parsed && parsed.isPublic === false) {
        hiddenUserIds.add(uid);
      }
    } catch {}
  }

  const computed = computeLeaderboard({
    historyRows,
    users,
    hiddenUserIds,
    nowMs: Date.now(),
    limit: 50,
  });

  const userMap = new Map<string, any>();
  for (const u of users || []) {
    if (u?.id) userMap.set(String(u.id), u);
  }

  const snapshot: CachedSnapshot = {
    computedAt: Date.now(),
    allTime: computed.allTime,
    weekly: computed.weekly,
    userMap,
  };
  cachedSnapshot = snapshot;
  return snapshot;
}

async function getLeaderboardSnapshot(): Promise<CachedSnapshot> {
  if (cachedSnapshot && Date.now() - cachedSnapshot.computedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }
  if (!inflightRefresh) {
    inflightRefresh = computeFreshSnapshot().finally(() => {
      inflightRefresh = null;
    });
  }
  try {
    return await inflightRefresh;
  } catch (err) {
    if (cachedSnapshot) return cachedSnapshot;
    throw err;
  }
}

router.get("/leaderboard", async (req: Request, res: Response) => {
  try {
    const ip = getClientIp(req);
    if (!checkRateLimit(`leaderboard:${ip}`, 40, 60_000)) {
      res.status(429).json({ ok: false, error: "طلبات كثيرة جداً، انتظر قليلاً" });
      return;
    }

    const period = String(req.query.period || "all").toLowerCase() === "weekly" ? "weekly" : "all";
    const rawLimit = Number(req.query.limit || 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 5), 50) : 50;

    const snapshot = await getLeaderboardSnapshot();
    const activeBundle = period === "weekly" ? snapshot.weekly : snapshot.allTime;
    const entries = activeBundle.entries.slice(0, limit);

    const authUid = getAuthUserId(req);
    let myRank: any = null;
    if (authUid) {
      let userRecord = snapshot.userMap.get(String(authUid));
      if (!userRecord) {
        const rows = await sbSelect(
          "users",
          { id: `eq.${authUid}` },
          { select: "id,display_name,username,profile_image_url,profile_image_custom,avatar_color", limit: 1 },
        ).catch(() => []);
        userRecord = rows?.[0] || null;
      }
      myRank = buildSelfRankPayload({
        userId: authUid,
        userRecord,
        rankedBundle: activeBundle,
        allTimeBundle: snapshot.allTime,
      });
    }

    res.json({
      ok: true,
      period,
      updatedAt: snapshot.computedAt,
      totalRankedUsers: activeBundle.fullRanked.length,
      ranks: LEADERBOARD_RANKS,
      entries,
      myRank,
    });
  } catch (err: any) {
    console.error("[leaderboard] GET error:", err?.message || err);
    res.status(500).json({ ok: false, error: "تعذر تحميل قائمة أبرز المستخدمين" });
  }
});

export default router;
