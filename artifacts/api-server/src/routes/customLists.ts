import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { sbSelect, sbUpsert } from "../lib/supabaseClient.js";
import { checkRateLimit, getClientIp, getMobileUserId, getMobileUserAuth, getRequestAppScope, type AppScope } from "../lib/security.js";
import {
  MAX_CUSTOM_LISTS,
  MAX_ITEMS_PER_LIST,
  normalizeCustomListItem,
  sanitizeCustomListInput,
} from "../lib/animeDiscoveryLogic.mjs";

const router = Router();

interface CustomListItem {
  itemId: string;
  mediaType: string;
  title: string;
  titleAr?: string;
  cover: string;
  score: number | null;
  route?: string;
  addedAt: number;
}

interface CustomList {
  id: string;
  name: string;
  icon: string;
  color: string;
  createdAt: number;
  updatedAt: number;
  items: CustomListItem[];
}

function getUserId(req: Request): string | null {
  const mobileUserId = getMobileUserId(req);
  if (mobileUserId) return mobileUserId;
  return (req.session as any)?.userId || (req.session as any)?.emailUserId || null;
}

function getScope(req: Request): AppScope {
  return getMobileUserAuth(req)?.scope || ((req.session as any)?.appScope === "film" ? "film" : getRequestAppScope(req));
}
function storageKey(userId: string, scope: AppScope = "anime"): string {
  return scope === "film" ? `film_custom_lists:${userId}` : `user_custom_lists:${userId}`;
}

async function loadUserLists(userId: string, scope: AppScope = "anime"): Promise<CustomList[]> {
  try {
    const rows = await sbSelect("app_config", { key: `eq.${storageKey(userId, scope)}` }, { limit: 1 });
    const raw = rows?.[0]?.value;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveUserLists(userId: string, lists: CustomList[], scope: AppScope = "anime"): Promise<void> {
  await sbUpsert("app_config", { key: storageKey(userId, scope), value: JSON.stringify(lists) }, "key");
}

// GET /api/user/lists
router.get("/user/lists", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول للوصول لقوائمك السحابية" });
    return;
  }
  const lists = await loadUserLists(userId, getScope(req));
  res.json({ lists });
});

// POST /api/user/lists — create new custom list
router.post("/user/lists", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const ip = getClientIp(req);
  if (!checkRateLimit(`cl_write:${ip}:${userId}`, 60, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });
    return;
  }

  const check = sanitizeCustomListInput(req.body);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }

  const lists = await loadUserLists(userId, getScope(req));
  if (lists.length >= MAX_CUSTOM_LISTS) {
    res.status(400).json({ error: `الحد الأقصى هو ${MAX_CUSTOM_LISTS} قائمة مخصصة` });
    return;
  }

  const now = Date.now();
  const newList: CustomList = {
    id: `lst_${crypto.randomBytes(6).toString("hex")}`,
    name: check.name,
    icon: check.icon,
    color: check.color,
    createdAt: now,
    updatedAt: now,
    items: [],
  };

  lists.unshift(newList);
  await saveUserLists(userId, lists, getScope(req));
  res.status(201).json({ list: newList, lists });
});

// PATCH /api/user/lists/:listId — rename / change color / icon
router.patch("/user/lists/:listId", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const listId = String(req.params.listId || "").trim();
  const lists = await loadUserLists(userId, getScope(req));
  const idx = lists.findIndex((l) => l.id === listId);
  if (idx === -1) {
    res.status(404).json({ error: "القائمة غير موجودة" });
    return;
  }

  const mergedInput = {
    name: req.body?.name ?? lists[idx].name,
    icon: req.body?.icon ?? lists[idx].icon,
    color: req.body?.color ?? lists[idx].color,
  };
  const check = sanitizeCustomListInput(mergedInput);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }

  lists[idx] = {
    ...lists[idx],
    name: check.name,
    icon: check.icon,
    color: check.color,
    updatedAt: Date.now(),
  };
  await saveUserLists(userId, lists, getScope(req));
  res.json({ list: lists[idx], lists });
});

// DELETE /api/user/lists/:listId
router.delete("/user/lists/:listId", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const listId = String(req.params.listId || "").trim();
  const lists = await loadUserLists(userId, getScope(req));
  const filtered = lists.filter((l) => l.id !== listId);
  if (filtered.length === lists.length) {
    res.status(404).json({ error: "القائمة غير موجودة" });
    return;
  }
  await saveUserLists(userId, filtered, getScope(req));
  res.json({ ok: true, lists: filtered });
});

// POST /api/user/lists/:listId/items — add item
router.post("/user/lists/:listId/items", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const listId = String(req.params.listId || "").trim();
  const norm = normalizeCustomListItem(req.body);
  if (!norm.ok) {
    res.status(400).json({ error: norm.error });
    return;
  }

  const lists = await loadUserLists(userId, getScope(req));
  const target = lists.find((l) => l.id === listId);
  if (!target) {
    res.status(404).json({ error: "القائمة غير موجودة" });
    return;
  }

  const exists = target.items.some(
    (it) => it.itemId === norm.item.itemId && it.mediaType === norm.item.mediaType,
  );
  if (!exists) {
    if (target.items.length >= MAX_ITEMS_PER_LIST) {
      res.status(400).json({ error: `الحد الأقصى ${MAX_ITEMS_PER_LIST} عمل في القائمة الواحدة` });
      return;
    }
    target.items.unshift(norm.item);
    target.updatedAt = Date.now();
    await saveUserLists(userId, lists, getScope(req));
  }
  res.status(201).json({ list: target, lists });
});

// DELETE /api/user/lists/:listId/items/:itemId
router.delete("/user/lists/:listId/items/:itemId", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const listId = String(req.params.listId || "").trim();
  const itemId = decodeURIComponent(String(req.params.itemId || "")).trim();
  const mediaType = req.query.mediaType ? String(req.query.mediaType) : undefined;

  const lists = await loadUserLists(userId, getScope(req));
  const target = lists.find((l) => l.id === listId);
  if (!target) {
    res.status(404).json({ error: "القائمة غير موجودة" });
    return;
  }

  target.items = target.items.filter(
    (it) => !(it.itemId === itemId && (!mediaType || it.mediaType === mediaType)),
  );
  target.updatedAt = Date.now();
  await saveUserLists(userId, lists, getScope(req));
  res.json({ ok: true, list: target, lists });
});

// PUT /api/user/lists/sync — safely sync sanitized client lists with cloud
router.put("/user/lists/sync", async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "يجب تسجيل الدخول" });
    return;
  }
  const incoming = Array.isArray(req.body?.lists) ? req.body.lists : [];
  const cloud = await loadUserLists(userId, getScope(req));
  const byId = new Map<string, CustomList>();
  for (const l of cloud) byId.set(l.id, l);

  for (const rawList of incoming.slice(0, MAX_CUSTOM_LISTS)) {
    const check = sanitizeCustomListInput(rawList);
    if (!check.ok) continue;
    const id = typeof rawList?.id === "string" && /^lst_[a-zA-Z0-9_-]{4,32}$/.test(rawList.id)
      ? rawList.id
      : `lst_${crypto.randomBytes(6).toString("hex")}`;
    const existing = byId.get(id);
    const mergedItemsMap = new Map<string, CustomListItem>();
    for (const it of existing?.items || []) {
      mergedItemsMap.set(`${it.mediaType}:${it.itemId}`, it);
    }
    for (const rawIt of (Array.isArray(rawList?.items) ? rawList.items : []).slice(0, MAX_ITEMS_PER_LIST)) {
      const norm = normalizeCustomListItem(rawIt);
      if (norm.ok) {
        mergedItemsMap.set(`${norm.item.mediaType}:${norm.item.itemId}`, norm.item);
      }
    }
    byId.set(id, {
      id,
      name: check.name,
      icon: check.icon,
      color: check.color,
      createdAt: Number(existing?.createdAt || rawList?.createdAt) || Date.now(),
      updatedAt: Date.now(),
      items: Array.from(mergedItemsMap.values()).slice(0, MAX_ITEMS_PER_LIST),
    });
  }

  const finalLists = Array.from(byId.values()).slice(0, MAX_CUSTOM_LISTS);
  await saveUserLists(userId, finalLists, getScope(req));
  res.json({ lists: finalLists });
});

export default router;
