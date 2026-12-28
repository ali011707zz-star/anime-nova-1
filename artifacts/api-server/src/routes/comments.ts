import { persistAvatarToDiskIfDataUrl } from "../lib/avatarStorage.js";
import { Router, type Request, type Response } from "express";
import { sbSelect, sbInsert, sbDelete, sbPatch } from "../lib/supabaseClient.js";
import { checkRateLimit, getClientIp, getMobileUserId, getMobileUserAuth, getRequestAppScope } from "../lib/security.js";
import { loadUserPublicPrefs } from "./publicProfile.js";
import { scopedTable, usersTable, type AppScope } from "../lib/accountScope.js";
import { sendMobilePush } from "./push.js";

const router = Router();

function getScope(req: Request): AppScope {
  const auth = getMobileUserAuth(req);
  if (auth) return auth.scope;
  const sess = (req.session as any)?.appScope;
  if (sess === "film" || sess === "anime") return sess;
  return getRequestAppScope(req);
}

async function getUserId(req: Request): Promise<string | null> {
  const scope = getScope(req);
  const sessionId = (req.session as any)?.userId || (req.session as any)?.emailUserId || null;
  if (sessionId && ((req.session as any)?.appScope || "anime") === scope) return sessionId;

  const mobileUserId = getMobileUserId(req);
  if (mobileUserId) {
    try {
      const rows = await sbSelect(usersTable(scope), { id: `eq.${mobileUserId}` }, { limit: 1 });
      if (rows.length > 0) return mobileUserId;
    } catch { /* ignore */ }
  }
  return null;
}

function mapRow(
  r: any,
  liked: boolean,
  profile?: any,
  extra?: { animeTitle?: string | null; replyCount?: number },
) {
  return {
    id:              r.id,
    userId:          r.user_id,
    username:        r.username,
    displayName:     profile?.display_name || null,
    userHandle:      r.user_handle  || null,
    avatarUrl:       profile?.profile_image_custom || r.avatar_url || null,
    animeId:         r.anime_id     ?? null,
    tmdbId:          r.tmdb_id      ?? null,
    animeType:       r.anime_type   || "anime",
    animeTitle:      extra?.animeTitle ?? null,
    episodeNumber:   r.episode_number ?? null,
    text:            r.text,
    likes:           r.likes || 0,
    replyCount:      extra?.replyCount ?? 0,
    createdAt:       r.created_at,
    parentId:        r.parent_id    || null,
    replyToUsername: r.reply_to_username || null,
    liked,
  };
}

async function enrichCommentRows(rows: any[], scope: AppScope, viewerUserId: string | null) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id).filter(Boolean);
  let likedIds = new Set<string>();
  let replyCountMap = new Map<string, number>();
  let profiles = new Map<string, any>();

  const userIds = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean)));
  const [likeRows, replyRows, userRows, titleMap] = await Promise.all([
    viewerUserId && ids.length
      ? sbSelect(scopedTable(scope, "comment_likes"), {
          user_id: `eq.${viewerUserId}`,
          comment_id: `in.(${ids.join(",")})`,
        }).catch(() => [])
      : Promise.resolve([]),
    ids.length
      ? sbSelect(scopedTable(scope, "comments"), {
          parent_id: `in.(${ids.join(",")})`,
        }, { select: "id,parent_id", limit: 2000 }).catch(() => [])
      : Promise.resolve([]),
    userIds.length
      ? sbSelect(usersTable(scope), { id: `in.(${userIds.join(",")})` }, { limit: userIds.length }).catch(() => [])
      : Promise.resolve([]),
    getCachedCommentAnimeTitles().catch(() => new Map<string, string>()),
  ]);

  likedIds = new Set((likeRows as any[]).map((l: any) => String(l.comment_id)));
  for (const rep of replyRows as any[]) {
    const pid = String(rep?.parent_id || "");
    if (!pid) continue;
    replyCountMap.set(pid, (replyCountMap.get(pid) || 0) + 1);
  }
  profiles = new Map((userRows as any[]).map((u: any) => [String(u.id), u]));

  return rows.map((r) => {
    const tKey = String(r.anime_id || r.tmdb_id || "").trim();
    const animeTitle = tKey ? (titleMap.get(tKey) || null) : null;
    return mapRow(r, likedIds.has(String(r.id)), profiles.get(String(r.user_id)), {
      animeTitle,
      replyCount: replyCountMap.get(String(r.id)) || 0,
    });
  });
}

export async function notifyCommentTargets(input: {
  comment: any;
  actorUserId: string;
  actorName: string;
  allowSelfNotify?: boolean;
  directTargetUserId?: string | null;
  animeTitle?: string | null;
  posterUrl?: string | null;
  isAdminReply?: boolean;
  scope?: AppScope;
}): Promise<{ targetUsers: number; delivered: number }> {
  const targetIds = new Set<string>();
  const parentId = input.comment?.parent_id;

  if (input.directTargetUserId) {
    const directId = String(input.directTargetUserId).trim();
    if (
      directId &&
      directId !== "admin" &&
      (input.allowSelfNotify || directId !== String(input.actorUserId))
    ) {
      targetIds.add(directId);
    }
  }

  if (parentId) {
    const parents = await sbSelect(scopedTable(input.scope || "anime", "comments"), { id: `eq.${parentId}` }, { limit: 1 });
    const parentUserId = parents[0]?.user_id;
    if (
      parentUserId &&
      String(parentUserId) !== "admin" &&
      (input.allowSelfNotify || String(parentUserId) !== String(input.actorUserId))
    ) {
      targetIds.add(String(parentUserId));
    }
  }

  const handles = new Set<string>();
  const text = String(input.comment?.text || "");
  const mentionPattern = /@([a-zA-Z0-9_.]{3,32})/g;
  let match: RegExpExecArray | null;
  while ((match = mentionPattern.exec(text)) !== null) handles.add(match[1].toLowerCase());

  for (const username of handles) {
    const users = await sbSelect(usersTable(input.scope || "anime"), { username: `eq.${username}` }, { limit: 1 });
    const mentionedUserId = users[0]?.id;
    if (
      mentionedUserId &&
      String(mentionedUserId) !== "admin" &&
      (input.allowSelfNotify || String(mentionedUserId) !== String(input.actorUserId))
    ) {
      targetIds.add(String(mentionedUserId));
    }
  }

  if (!targetIds.size) {
    console.info(`[comments] notifyCommentTargets: no target userIds for comment=${input.comment?.id}`);
    return { targetUsers: 0, delivered: 0 };
  }

  const snippet = text.trim().slice(0, 120);
  const titlePrefix = input.animeTitle ? `${input.animeTitle}` : "";
  const epLabel = input.comment?.episode_number != null ? ` · الحلقة ${input.comment.episode_number}` : "";
  const notificationTitle = input.isAdminReply
    ? `💬 رد من إدارة Anime NOVA${titlePrefix ? ` (${titlePrefix}${epLabel})` : ""}`
    : (parentId || input.directTargetUserId ? "💬 رد جديد على تعليقك" : "💬 تم ذكرك في تعليق");
  const notificationBody = snippet
    ? `${input.actorName || "مستخدم"}: ${snippet}`
    : `${input.actorName || "مستخدم"} أرسل لك إشعارًا في التعليقات`;

  const counts = await Promise.all([...targetIds].map((userId) =>
    sendMobilePush({
      userId,
      appScope: input.scope || "anime",
      eventKey: `comment:${String(input.comment?.id || Date.now())}:${userId}`,
      title: notificationTitle,
      body: notificationBody,
      posterUrl: input.posterUrl || undefined,
      data: {
        type: parentId || input.directTargetUserId ? "comment-reply" : "comment-mention",
        contentKind: "comment",
        commentId: String(input.comment?.id || ""),
        animeId: input.comment?.anime_id ?? null,
        tmdbId: input.comment?.tmdb_id ?? null,
        episode: input.comment?.episode_number ?? null,
        title: input.animeTitle || "",
      },
    }).catch((error: any) => {
      console.warn(`[comments] push failed: ${error?.message || String(error)}`);
      return 0;
    }),
  ));

  const delivered = counts.reduce((sum, n) => sum + (Number(n) || 0), 0);
  console.info(`[comments] notifyCommentTargets comment=${input.comment?.id} targets=${targetIds.size} delivered=${delivered}`);
  return { targetUsers: targetIds.size, delivered };
}

/* ─────────────────────────────────────────
   GET /api/comments/mine?limit=&offset=
   Authenticated profile feed. The user ID always comes from the session/token,
   never from a client-supplied query parameter.
───────────────────────────────────────── */
router.get("/comments/mine", async (req: Request, res: Response) => {
  const scope = getScope(req);
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "يجب تسجيل الدخول" });

  try {
    const parsedLimit = Number.parseInt(String(req.query.limit || "50"), 10);
    const parsedOffset = Number.parseInt(String(req.query.offset || "0"), 10);
    const limit = Math.min(Math.max(Number.isFinite(parsedLimit) ? parsedLimit : 50, 1), 100);
    const offset = Math.max(Number.isFinite(parsedOffset) ? parsedOffset : 0, 0);
    const rows = await sbSelect(scopedTable(scope, "comments"), {
      user_id: `eq.${userId}`,
      order: "created_at.desc",
    }, { limit: Math.min(limit + offset, 500) });
    const comments = await enrichCommentRows(rows.slice(offset, offset + limit), scope, userId);
    return res.json({ comments, total: rows.length });
  } catch (err) {
    console.error("[comments] mine:", err);
    return res.status(500).json({ error: "تعذّر تحميل تعليقات الحساب" });
  }
});

/* ─────────────────────────────────────────
   GET /api/comments/community?filter=all|general|episodes&sort=newest|popular&limit=&offset=
───────────────────────────────────────── */
router.get("/comments/community", async (req: Request, res: Response) => {
  try {
    const scope = getScope(req);
    const viewerId = await getUserId(req);
    const filterMode = String(req.query.filter || "all").toLowerCase();
    const sortMode = String(req.query.sort || "newest").toLowerCase();
    const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const dbFilter: Record<string, string> = {
      parent_id: "is.null",
      order: sortMode === "popular" ? "likes.desc,created_at.desc" : "created_at.desc",
    };
    if (filterMode === "general") {
      dbFilter["anime_type"] = "eq.community";
    } else if (filterMode === "episodes") {
      dbFilter["episode_number"] = "not.is.null";
    }

    const rows = await sbSelect(scopedTable(scope, "comments"), dbFilter, { limit: Math.min(limit + offset, 250) });
    const page = rows.slice(offset, offset + limit);
    const comments = await enrichCommentRows(page, scope, viewerId);
    return res.json({ comments, total: rows.length });
  } catch (err) {
    console.error("[comments] community:", err);
    return res.status(500).json({ error: "تعذّر تحميل تعليقات المجتمع" });
  }
});

/* ─────────────────────────────────────────
   GET /api/users/:userId/comments?sort=newest|popular&limit=&offset=
───────────────────────────────────────── */
router.get("/users/:userId/comments", async (req: Request, res: Response) => {
  try {
    const scope = getScope(req);
    const targetUserId = String(req.params.userId || "").trim().slice(0, 80);
    if (!targetUserId || !/^[a-zA-Z0-9_.:-]+$/.test(targetUserId)) {
      return res.status(400).json({ error: "معرّف مستخدم غير صالح" });
    }
    const viewerId = await getUserId(req);
    const isOwner = Boolean(viewerId && viewerId === targetUserId);
    if (!isOwner) {
      const prefs = await loadUserPublicPrefs(targetUserId, scope);
      if (!prefs.isPublic || prefs.showComments === false) {
        return res.json({ comments: [], total: 0, isPrivate: true });
      }
    }

    const sortMode = String(req.query.sort || "newest").toLowerCase();
    const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const rows = await sbSelect(scopedTable(scope, "comments"), {
      user_id: `eq.${targetUserId}`,
      order: sortMode === "popular" ? "likes.desc,created_at.desc" : "created_at.desc",
    }, { limit: Math.min(limit + offset, 300) });

    const page = rows.slice(offset, offset + limit);
    const comments = await enrichCommentRows(page, scope, viewerId);
    return res.json({ comments, total: rows.length, isPrivate: false });
  } catch (err) {
    console.error("[comments] user comments:", err);
    return res.status(500).json({ error: "تعذّر تحميل تعليقات العضو" });
  }
});

/* ─────────────────────────────────────────
   GET /api/comments?animeId=&ep=&limit=&offset=
   GET /api/comments?tmdbId=&ep=&limit=&offset=
───────────────────────────────────────── */
router.get("/comments", async (req: Request, res: Response) => {
  try {
    const rawAnimeId = req.query.animeId;
    const animeId = (rawAnimeId && rawAnimeId !== "null") ? Number(rawAnimeId) : null;
    const rawTmdbId = req.query.tmdbId;
    const tmdbId  = (rawTmdbId && rawTmdbId !== "null") ? String(rawTmdbId) : null;
    const ep      = req.query.ep !== undefined ? Number(req.query.ep) : null;
    const limit   = Math.min(Number(req.query.limit) || 100, 200);
    const offset  = Number(req.query.offset) || 0;
    const scope = getScope(req);
    const userId  = await getUserId(req);

    if (!animeId && !tmdbId) return res.status(400).json({ error: "animeId أو tmdbId مطلوب" });

    const sortMode = String(req.query.sort || "oldest").toLowerCase();
    const filter: Record<string, string> = {
      order: sortMode === "newest" ? "created_at.desc" : sortMode === "popular" ? "likes.desc,created_at.desc" : "created_at.asc",
    };
    if (animeId !== null)     filter["anime_id"]       = `eq.${animeId}`;
    if (tmdbId  !== null)     filter["tmdb_id"]        = `eq.${tmdbId}`;
    if (ep !== null)          filter["episode_number"] = `eq.${ep}`;
    else                      filter["episode_number"] = "is.null";

    const rows = await sbSelect(scopedTable(scope, "comments"), filter, { limit: limit + offset });
    const page = rows.slice(offset, offset + limit);
    const result = await enrichCommentRows(page, scope, userId);
    return res.json({ comments: result, total: result.length });
  } catch (err) {
    console.error("[comments] GET:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

const COMMENT_TITLES_CONFIG_KEY = "comment_anime_titles";
const commentTitlesMemCache = new Map<string, string>();
let commentTitlesLoaded = false;

export async function getCachedCommentAnimeTitles(): Promise<Map<string, string>> {
  if (!commentTitlesLoaded) {
    commentTitlesLoaded = true;
    try {
      const rows = await sbSelect("app_config", { key: `eq.${COMMENT_TITLES_CONFIG_KEY}` }, { limit: 1 });
      if (rows[0]?.value) {
        const parsed = JSON.parse(String(rows[0].value));
        if (parsed && typeof parsed === "object") {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string" && v.trim()) commentTitlesMemCache.set(k, v.trim());
          }
        }
      }
    } catch { /* ignore */ }
  }
  return commentTitlesMemCache;
}

export async function rememberCommentAnimeTitle(key: string | number | null | undefined, title: string | null | undefined): Promise<void> {
  const k = String(key || "").trim();
  const t = String(title || "").trim();
  if (!k || !t || t === "التعليقات" || t === "أنمي") return;
  await getCachedCommentAnimeTitles();
  if (commentTitlesMemCache.get(k) === t) return;
  commentTitlesMemCache.set(k, t);
  try {
    const { setDbConfig } = await import("../lib/dbConfig.js");
    await setDbConfig(COMMENT_TITLES_CONFIG_KEY, JSON.stringify(Object.fromEntries(commentTitlesMemCache)));
  } catch { /* ignore */ }
}

/* ─────────────────────────────────────────
   POST /api/comments
───────────────────────────────────────── */
router.post("/comments", async (req: Request, res: Response) => {
  const scope = getScope(req);
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "يجب تسجيل الدخول للتعليق" });

  try {
    const {
      animeId, tmdbId, episodeNumber, text: txt,
      username, userHandle, avatarUrl, animeType,
      parentId, replyToUsername, animeTitle,
    } = req.body;

    const isCommunityPost = animeType === "community";
    if (!txt?.trim() || (!isCommunityPost && !animeId && !tmdbId))
      return res.status(400).json({ error: isCommunityPost ? "نص التعليق مطلوب" : "animeId أو tmdbId + النص مطلوبان" });
    if (txt.trim().length > 1000)
      return res.status(400).json({ error: "التعليق طويل جداً (الحد 1000 حرف)" });

    if (animeTitle) {
      void rememberCommentAnimeTitle(animeId || tmdbId, String(animeTitle));
    }

    const baseRow = {
      user_id:           userId,
      username:          username || "مستخدم",
      avatar_url:        persistAvatarToDiskIfDataUrl(avatarUrl) || null,
      anime_id:          animeId ? Number(animeId) : null,
      tmdb_id:           tmdbId  ? String(tmdbId)  : null,
      episode_number:    episodeNumber !== undefined && episodeNumber !== null ? Number(episodeNumber) : null,
      anime_type:        animeType || "anime",
      text:              txt.trim(),
      likes:             0,
      parent_id:         parentId || null,
      reply_to_username: replyToUsername || null,
    };

    let row = await sbInsert(scopedTable(scope, "comments"), { ...baseRow, user_handle: userHandle || null });

    // إذا فشل الإدراج (مثلاً عمود user_handle ناقص في Supabase القديم) — أعد المحاولة بدونه
    if (!row) {
      console.warn("[comments] sbInsert with user_handle failed — retrying without it");
      row = await sbInsert(scopedTable(scope, "comments"), baseRow);
    }

    if (!row) {
      console.error("[comments] POST: sbInsert returned null after retry");
      return res.status(500).json({ error: "فشل إنشاء التعليق في قاعدة البيانات" });
    }

    void notifyCommentTargets({
      comment: row,
      actorUserId: userId,
      actorName: username || "مستخدم",
      scope,
    }).catch((error: any) => {
      console.warn(`[comments] target notification failed: ${error?.message || String(error)}`);
    });

    return res.status(201).json({ comment: mapRow(row, false) });
  } catch (err) {
    console.error("[comments] POST:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ─────────────────────────────────────────
   DELETE /api/comments/:id
───────────────────────────────────────── */
router.delete("/comments/:id", async (req: Request, res: Response) => {
  const scope = getScope(req);
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "غير مصرّح" });

  try {
    await sbDelete(scopedTable(scope, "comments"), { id: `eq.${req.params.id}`, user_id: `eq.${userId}` });
    return res.json({ ok: true });
  } catch (err) {
    console.error("[comments] DELETE:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ─────────────────────────────────────────
   POST /api/comments/:id/like — toggle
───────────────────────────────────────── */
router.post("/comments/:id/like", async (req: Request, res: Response) => {
  const scope = getScope(req);
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "يجب تسجيل الدخول" });

  try {
    const commentId = req.params.id;

    const existing = await sbSelect(scopedTable(scope, "comment_likes"), {
      comment_id: `eq.${commentId}`,
      user_id:    `eq.${userId}`,
    }, { limit: 1 });

    let liked: boolean;

    if (existing.length > 0) {
      await sbDelete(scopedTable(scope, "comment_likes"), { comment_id: `eq.${commentId}`, user_id: `eq.${userId}` });
      liked = false;
    } else {
      await sbInsert(scopedTable(scope, "comment_likes"), { comment_id: commentId, user_id: userId });
      liked = true;
    }

    // احسب عدد الإعجابات الجديد
    const allLikes = await sbSelect(scopedTable(scope, "comment_likes"), { comment_id: `eq.${commentId}` });
    const newLikes = allLikes.length;
    await sbPatch(scopedTable(scope, "comments"), { id: `eq.${commentId}` }, { likes: newLikes });

    return res.json({ liked, likes: newLikes });
  } catch (err) {
    console.error("[comments] like:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ─────────────────────────────────────────
   GET /api/comments/count?animeId=&tmdbId=
───────────────────────────────────────── */
router.get("/comments/count", async (req: Request, res: Response) => {
  const scope = getScope(req);
  try {
    const rawAnimeId2 = req.query.animeId;
    const animeId = (rawAnimeId2 && rawAnimeId2 !== "null") ? Number(rawAnimeId2) : null;
    const rawTmdbId2 = req.query.tmdbId;
    const tmdbId  = (rawTmdbId2 && rawTmdbId2 !== "null") ? String(rawTmdbId2) : null;
    if (!animeId && !tmdbId) return res.status(400).json({ error: "animeId أو tmdbId مطلوب" });

    const filter: Record<string, string> = {};
    if (animeId !== null) filter["anime_id"] = `eq.${animeId}`;
    else                  filter["tmdb_id"]  = `eq.${tmdbId!}`;

    const rows = await sbSelect(scopedTable(scope, "comments"), filter);
    const counts: Record<string, number> = {};
    for (const row of rows) {
      const key = row.episode_number === null ? "anime" : String(row.episode_number);
      counts[key] = (counts[key] || 0) + 1;
    }
    return res.json({ counts });
  } catch (err) {
    console.error("[comments] count:", err);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
});

/* ─────────────────────────────────────────
   POST /api/comments/:id/report
───────────────────────────────────────── */
router.post("/comments/:id/report", async (req: Request, res: Response) => {
  const scope = getScope(req);
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "يجب تسجيل الدخول للإبلاغ" });

  const ip = getClientIp(req);
  if (!checkRateLimit(`comment_report:${ip}:${userId}`, 15, 60_000)) {
    return res.status(429).json({ error: "بلاغات كثيرة في وقت قصير، حاول لاحقاً" });
  }

  try {
    const commentId = String(req.params.id || "").trim().slice(0, 80);
    if (!commentId) return res.status(400).json({ error: "معرّف التعليق مطلوب" });
    const reason = String(req.body?.reason || "محتوى مخالف").trim().slice(0, 120);
    const details = String(req.body?.details || "").trim().slice(0, 300);

    const rows = await sbSelect(scopedTable(scope, "comments"), { id: `eq.${commentId}` }, { limit: 1 });
    const target = rows?.[0];
    if (!target) return res.status(404).json({ error: "التعليق غير موجود" });

    const reporterRows = await sbSelect(usersTable(scope), { id: `eq.${userId}` }, { limit: 1 }).catch(() => []);
    const reporterName = String(reporterRows?.[0]?.display_name || reporterRows?.[0]?.username || userId).slice(0, 80);
    const preview = String(target.text || "").replace(/\s+/g, " ").slice(0, 180);
    const msg = [
      `بلاغ عن تعليق #${commentId}`,
      `السبب: ${reason}`,
      `صاحب التعليق: ${target.username || target.user_id}`,
      details ? `ملاحظة: ${details}` : "",
      `النص: "${preview}"`,
    ].filter(Boolean).join(" | ").slice(0, 950);

    await sbInsert("reports", {
      type: "comment_report",
      message: msg,
      page: "/comments",
      user_display_name: reporterName,
    });

    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error("[comments] report:", err);
    return res.status(500).json({ error: "تعذّر إرسال البلاغ" });
  }
});

export default router;
