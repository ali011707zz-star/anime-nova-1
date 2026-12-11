import { Router, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { sbDelete, sbInsertIgnore, sbPatch, sbSelect, sbUpsert } from "../lib/supabaseClient.js";
import { getMobileUserId, checkRateLimit, getClientIp, getRequestAppScope, fetchExternalSafely, type AppScope } from "../lib/security.js";
import { sendFcmMessage } from "../lib/fcm.js";
import {
  DEFAULT_NOTIFICATION_POSTER_URL,
  pushCategoriesForScope,
  buildAnimeOrDonghuaPushPayload,
  buildDubbedPushPayload,
  buildMangaPushPayload,
  buildNewsPushPayload,
  isTokenMutedForCategory,
  normalizePushCategory,
  resolveDeviceChannelId,
  resolvePublicNotificationPosterUrl,
  sanitizeChannelId,
  sanitizeMutedCategories,
} from "../lib/pushAlertsLogic.mjs";

const router = Router();
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
const EXPO_TOKEN_RE = /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/;
const PUSH_DELIVERIES_TABLE = "mobile_push_deliveries";
const EPISODE_ALERTS_TABLE = "mobile_episode_alerts";
const PUSH_PREFS_PREFIX = "push_prefs:";
const FILM_PUSH_PREFS_PREFIX = "film_push_prefs:";
const ALLOWED_ALERT_KINDS = new Set(["anime", "donghua", "dubbed-anime", "dubbed", "aw-dubbed", "stardima", "animation", "manga", "film", "drama"]);

type EpisodeAlertRow = {
  id: number;
  token: string;
  user_id?: string | null;
  content_kind: string;
  content_key: string;
  anime_id?: number | null;
  title: string;
  title_ar?: string | null;
  normalized_title: string;
  poster_url?: string | null;
  created_at: string;
};

function normalizeAlertKind(raw: unknown): string {
  const k = String(raw || "").trim().toLowerCase();
  return ALLOWED_ALERT_KINDS.has(k) ? k : "anime";
}

function normalizeAlertContentKey(kind: string, raw: unknown): string {
  const val = String(raw || "").trim();
  if (!val) return "";
  if (kind === "anime" || kind === "donghua") {
    const digits = val.replace(/[^0-9]/g, "");
    return digits || val.toLowerCase();
  }
  return val.toLowerCase();
}

function tokenPrefKey(token: string, scope: AppScope = "anime"): string {
  const prefix = scope === "film" ? FILM_PUSH_PREFS_PREFIX : PUSH_PREFS_PREFIX;
  return `${prefix}${createHash("sha1").update(token).digest("hex")}`;
}

async function getMutedCategoriesForToken(token: string, scope: AppScope = "anime"): Promise<string[]> {
  try {
    const rows = await sbSelect<{ key: string; value: string }>(
      "app_config",
      { key: `eq.${tokenPrefKey(token, scope)}` },
      { limit: 1 },
    );
    if (!rows[0]?.value) return [];
    const parsed = JSON.parse(rows[0].value);
    return sanitizeMutedCategories(Array.isArray(parsed) ? parsed : parsed?.mutedCategories, scope);
  } catch {
    return [];
  }
}

async function setMutedCategoriesForToken(token: string, rawCategories: unknown, scope: AppScope = "anime"): Promise<string[]> {
  const clean = sanitizeMutedCategories(rawCategories, scope);
  await sbUpsert(
    "app_config",
    { key: tokenPrefKey(token, scope), value: JSON.stringify({ mutedCategories: clean, updatedAt: new Date().toISOString() }) },
    "key",
  );
  return clean;
}

async function loadMutedCategoriesMap(tokens: string[], scope: AppScope = "anime"): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!tokens.length) return out;
  const keyToToken = new Map<string, string>();
  const keys: string[] = [];
  for (const token of tokens) {
    const k = tokenPrefKey(token, scope);
    if (!keyToToken.has(k)) {
      keyToToken.set(k, token);
      keys.push(k);
    }
  }
  try {
    for (let offset = 0; offset < keys.length; offset += 80) {
      const slice = keys.slice(offset, offset + 80);
      const rows = await sbSelect<{ key: string; value: string }>(
        "app_config",
        { key: `in.(${slice.join(",")})` },
        { limit: slice.length },
      );
      for (const row of rows) {
        const tok = keyToToken.get(row.key);
        if (!tok || !row.value) continue;
        try {
          const parsed = JSON.parse(row.value);
          out.set(tok, sanitizeMutedCategories(Array.isArray(parsed) ? parsed : parsed?.mutedCategories, scope));
        } catch {
          out.set(tok, []);
        }
      }
    }
  } catch (err) {
    console.warn("[push] loadMutedCategoriesMap failed:", err instanceof Error ? err.message : String(err));
  }
  return out;
}

// ── Poster proxy cache & WebP->JPEG transcoder for guaranteed Android FCM BigPicture rendering ──
type CachedPoster = { buf: Buffer; contentType: string; expiresAt: number };
const POSTER_PROXY_CACHE = new Map<string, CachedPoster>();
const POSTER_PROXY_TTL_MS = 30 * 60_000;
const POSTER_PROXY_MAX_ENTRIES = 250;

function isPrivateIpAddress(ip: string): boolean {
  if (!ip) return true;
  if (ip === "::1" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const parts = v4.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function transcodePosterToJpeg(inputBuf: Buffer): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const pyCode = [
      "import sys, io",
      "from PIL import Image",
      "raw = sys.stdin.buffer.read()",
      "im = Image.open(io.BytesIO(raw))",
      "if im.mode not in ('RGB', 'L'): im = im.convert('RGB')",
      "im.thumbnail((720, 1080))",
      "out = io.BytesIO()",
      "im.save(out, format='JPEG', quality=84, optimize=True)",
      "sys.stdout.buffer.write(out.getvalue())",
    ].join("\n");
    const child = execFile("python3", ["-c", pyCode], { encoding: "buffer", maxBuffer: 4 * 1024 * 1024, timeout: 5000 }, (err, stdout) => {
      if (err || !stdout || stdout.length < 100) return resolve(null);
      resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
    });
    try {
      child.stdin?.end(inputBuf);
    } catch {
      resolve(null);
    }
  });
}

router.get(["/push/poster", "/poster"], async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
  if (!rawUrl || rawUrl.length > 1500) {
    return res.status(400).end();
  }
  const cached = POSTER_PROXY_CACHE.get(rawUrl);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).send(cached.buf);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).end();
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return res.status(400).end();
  }
  const host = parsed.hostname.toLowerCase();
  const isSelfPublic = host === "anime-nova.top" || host === "animenovaa.duckdns.org";
  let fetchUrl = rawUrl;
  if (isSelfPublic) {
    // Only first-party poster/image routes may be fetched via loopback;
    // never arbitrary own-API paths.
    if (!/^\/(?:api\/(?:tg-media\/poster\/|film\/poster|dubbed\/(?:animezid\/poster|carateen\/poster|sd2\/poster|img)|avatars\/|manga\/(?:image-proxy|img-proxy))|push\/poster)/.test(parsed.pathname)) {
      return res.status(400).end();
    }
    const localPort = Number(process.env.PORT || 5000) || 5000;
    fetchUrl = `http://127.0.0.1:${localPort}${parsed.pathname}${parsed.search}`;
  } else {
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
      return res.status(403).end();
    }
    if (isIP(host)) {
      if (isPrivateIpAddress(host)) return res.status(403).end();
    } else {
      try {
        const resolved = await dnsLookup(host, { all: true });
        if (!resolved.length || resolved.some((r) => isPrivateIpAddress(r.address))) {
          return res.status(403).end();
        }
      } catch {
        return res.status(502).end();
      }
    }
  }
  try {
    let upstream = isSelfPublic
      ? await fetch(fetchUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36",
            Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
          },
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        })
      : await fetchExternalSafely(fetchUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36",
            Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
            Referer: `${parsed.origin}/`,
          },
          signal: AbortSignal.timeout(10_000),
        });
    if (isSelfPublic && upstream.status >= 300 && upstream.status < 400) {
      const loc = upstream.headers.get("location") || "";
      try { await upstream.body?.cancel(); } catch {}
      upstream = await fetchExternalSafely(new URL(loc, rawUrl).toString(), {
        headers: { Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8" },
        signal: AbortSignal.timeout(10_000),
      });
    }
    if (!upstream.ok) return res.status(502).end();
    const rawCt = (upstream.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    if (!rawCt.startsWith("image/") && rawCt !== "application/octet-stream") {
      return res.status(502).end();
    }
    const arr = await upstream.arrayBuffer();
    let buf: Buffer = Buffer.from(arr);
    if (!buf.length || buf.length > 8 * 1024 * 1024) return res.status(502).end();
    let finalCt = rawCt === "application/octet-stream" ? "image/jpeg" : rawCt;
    const needsTranscode =
      finalCt === "image/webp" ||
      finalCt === "image/avif" ||
      /\.webp(?:[?#]|$)/i.test(rawUrl) ||
      buf.length > 820 * 1024 ||
      (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP");
    if (needsTranscode) {
      const converted = await transcodePosterToJpeg(buf);
      if (converted) {
        buf = converted;
        finalCt = "image/jpeg";
      }
    }
    if (POSTER_PROXY_CACHE.size >= POSTER_PROXY_MAX_ENTRIES) {
      const oldestKey = POSTER_PROXY_CACHE.keys().next().value;
      if (oldestKey) POSTER_PROXY_CACHE.delete(oldestKey);
    }
    POSTER_PROXY_CACHE.set(rawUrl, { buf, contentType: finalCt, expiresAt: Date.now() + POSTER_PROXY_TTL_MS });
    res.setHeader("Content-Type", finalCt);
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).send(buf);
  } catch {
    return res.status(502).end();
  }
});

router.get(["/push/preferences", "/preferences"], async (req: Request, res: Response) => {
  const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
  if (!validToken(token)) {
    return res.status(400).json({ error: "Invalid push token" });
  }
  const scope = getRequestAppScope(req);
  const mutedCategories = await getMutedCategoriesForToken(token, scope);
  return res.json({ ok: true, scope, mutedCategories, categories: pushCategoriesForScope(scope) });
});

router.post(["/push/preferences", "/preferences"], async (req: Request, res: Response) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!validToken(token)) {
    return res.status(400).json({ error: "Invalid push token" });
  }
  try {
    const scope = getRequestAppScope(req);
    const mutedCategories = await setMutedCategoriesForToken(token, req.body?.mutedCategories, scope);
    return res.json({ ok: true, scope, mutedCategories, categories: pushCategoriesForScope(scope) });
  } catch (err) {
    console.warn("[push] preferences update failed:", err instanceof Error ? err.message : String(err));
    return res.status(500).json({ error: "Failed to save preferences" });
  }
});

function normalizeAlertTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .toLowerCase()
    .replace(/[^a-z0-9\u0621-\u064A]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripSd2Prefix(value: string): string {
  return String(value || "").trim().toLowerCase().replace(/^sd2[:_-]+/, "");
}
const RECEIPT_DELAY_MS = 15 * 60_000;
const MAX_RETRY_DELAY_MS = 24 * 60 * 60_000;
const TRANSIENT_EXPO_ERRORS = new Set([
  "MessageRateExceeded",
  "ExpoServerError",
  "ExpoPushReceiptTimeout",
  "ServiceUnavailable",
  "InternalServerError",
  "GatewayTimeout",
  "ECONNRESET",
  "ETIMEDOUT",
]);

type DeliveryStatus = "queued" | "retry" | "ticket_pending" | "sent" | "invalid_token" | "failed";

type PushDeliveryRow = {
  id: number;
  event_key: string;
  token: string;
  payload_json: string;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: string | null;
  ticket_id?: string | null;
  created_at: string;
  last_error?: string | null;
};

export type PushDeliverySummary = {
  eventKey: string;
  targets: number;
  delivered: number;
  pending: number;
  failed: number;
  /** True when every active target has a durable delivery row (delivery may still be pending). */
  queueReady: boolean;
  complete: boolean;
};

type PushTokenRow = {
  token: string;
  user_id?: string;
  platform?: string;
  app_version?: string;
  channel_id?: string | null;
  app_scope?: string | null;
  disabled_at?: string | null;
  last_seen_at?: string | null;
};

function isExpoToken(value: string): boolean {
  return EXPO_TOKEN_RE.test(value);
}

function validToken(value: unknown): value is string {
  return typeof value === "string" &&
    value.length >= 20 &&
    value.length <= 4096 &&
    !/[\u0000-\u0020\u007f]/.test(value) &&
    (EXPO_TOKEN_RE.test(value) || value.length >= 32);
}

router.post(["/push/register", "/register"], async (req: Request, res: Response) => {
  const scope = getRequestAppScope(req);
  const token = req.body?.token;
  const platform = req.body?.platform === "ios" ? "ios" : "android";
  if (!validToken(token) || (!isExpoToken(token) && platform !== "android")) {
    console.warn("[push] registration rejected: invalid push token or provider/platform mismatch");
    return res.status(400).json({ error: "Invalid push token" });
  }

  const appVersion = typeof req.body?.appVersion === "string"
    ? req.body.appVersion.slice(0, 32)
    : null;
  try {
    const previousToken = req.body?.previousToken;
    if (previousToken !== token && validToken(previousToken)) {
      const previousDisabled = await sbPatch(
        "mobile_push_tokens",
        { token: `eq.${previousToken}` },
        {
          disabled_at: new Date().toISOString(),
          last_seen_at: new Date().toISOString(),
        },
      );
      if (!previousDisabled) {
        const stillActive = await sbSelect<PushTokenRow>(
          "mobile_push_tokens",
          { token: `eq.${previousToken}`, disabled_at: "is.null" },
          { limit: 1, strict: true },
        );
        if (stillActive.length) {
          console.warn(`[push] previous token could not be disabled during provider migration platform=${platform}`);
          return res.status(503).json({ error: "Previous push token cleanup unavailable" });
        }
      }
    }

    const resolvedUserId =
      getMobileUserId(req) ||
      (req.session as any)?.userId ||
      (req.session as any)?.emailUserId ||
      (typeof req.body?.userId === "string" && /^[0-9a-fA-F-]{10,}$/.test(req.body.userId.trim())
        ? req.body.userId.trim()
        : undefined);

    const channelId = sanitizeChannelId(req.body?.channelId);
    const saved = await sbUpsert(
      "mobile_push_tokens",
      {
        token,
        ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
        platform,
        app_scope: scope,
        app_version: appVersion,
        ...(channelId ? { channel_id: channelId } : {}),
        last_seen_at: new Date().toISOString(),
        disabled_at: null,
      },
      "token",
    );
    if (!saved) {
      console.warn(`[push] registration unavailable platform=${platform} version=${appVersion || "unknown"}`);
      return res.status(503).json({ error: "Push registration unavailable" });
    }
    if (previousToken && previousToken !== token && validToken(previousToken)) {
      try {
        const oldAlerts = await sbSelect<EpisodeAlertRow>(
          EPISODE_ALERTS_TABLE,
          { token: `eq.${previousToken}`, app_scope: `eq.${scope}` },
          { limit: 500 },
        );
        for (const alert of oldAlerts) {
          await sbUpsert(
            EPISODE_ALERTS_TABLE,
            {
              token,
              app_scope: scope,
              ...(resolvedUserId || alert.user_id ? { user_id: resolvedUserId || alert.user_id } : {}),
              content_kind: alert.content_kind,
              content_key: alert.content_key,
              ...(alert.anime_id ? { anime_id: alert.anime_id } : {}),
              title: alert.title,
              ...(alert.title_ar ? { title_ar: alert.title_ar } : {}),
              normalized_title: alert.normalized_title || normalizeAlertTitle(alert.title_ar || alert.title),
              ...(alert.poster_url ? { poster_url: alert.poster_url } : {}),
            },
            "token,content_kind,content_key",
          ).catch(() => {});
        }
        if (oldAlerts.length > 0) {
          await sbDelete(EPISODE_ALERTS_TABLE, { token: `eq.${previousToken}`, app_scope: `eq.${scope}` }).catch(() => {});
          console.log(`[push] migrated ${oldAlerts.length} episode alerts to refreshed token`);
        }
      } catch (migrateErr: any) {
        console.warn("[push] episode alerts token migration warning:", migrateErr?.message || String(migrateErr));
      }
    }
    if (Array.isArray(req.body?.mutedCategories)) {
      await setMutedCategoriesForToken(token, req.body.mutedCategories, scope).catch(() => {});
    }
    console.log(`[push] registered device platform=${platform} scope=${scope} version=${appVersion || "unknown"}${resolvedUserId ? ` user=${resolvedUserId.slice(0, 8)}` : ""}`);
  } catch (error: any) {
    console.error("[push] registration failed:", error?.message || String(error));
    return res.status(503).json({ error: "Push registration unavailable" });
  }
  return res.json({ ok: true });
});

router.post(["/push/unregister", "/unregister"], async (req: Request, res: Response) => {
  const token = req.body?.token;
  if (!validToken(token)) return res.status(400).json({ error: "Invalid push token" });
  const updated = await sbPatch("mobile_push_tokens", { token: `eq.${token}` }, {
    disabled_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
  });
  if (!updated) {
    console.warn("[push] token unregister failed at database stage");
    return res.status(503).json({ error: "Push token unregister unavailable" });
  }
  return res.json({ ok: true });
});

router.get(["/push/alerts", "/alerts"], async (req: Request, res: Response) => {
  const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
  if (!validToken(token)) {
    return res.status(400).json({ error: "Invalid push token" });
  }
  try {
    const rows = await sbSelect<EpisodeAlertRow>(
      EPISODE_ALERTS_TABLE,
      { token: `eq.${token}`, app_scope: `eq.${getRequestAppScope(req)}`, order: "created_at.desc" },
      { limit: 500, strict: true },
    );
    return res.json({
      alerts: rows.map((row) => ({
        contentKind: row.content_kind,
        contentKey: row.content_key,
        animeId: row.anime_id ?? null,
        title: row.title,
        titleAr: row.title_ar ?? null,
        posterUrl: row.poster_url ?? null,
        createdAt: row.created_at,
      })),
    });
  } catch (error: any) {
    console.error("[push] GET /push/alerts failed:", error?.message || String(error));
    return res.status(503).json({ error: "Alerts unavailable" });
  }
});

router.post(["/push/alerts/toggle", "/alerts/toggle"], async (req: Request, res: Response) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!validToken(token)) {
    return res.status(400).json({ error: "Invalid push token" });
  }
  const contentKind = normalizeAlertKind(req.body?.contentKind);
  const contentKey = normalizeAlertContentKey(contentKind, req.body?.contentKey);
  if (!contentKey) {
    return res.status(400).json({ error: "Missing contentKey" });
  }
  const rawAnimeId = Number(req.body?.animeId);
  const animeId = Number.isFinite(rawAnimeId) && rawAnimeId > 0 ? Math.trunc(rawAnimeId) : null;
  const title = String(req.body?.title || req.body?.titleAr || contentKey).trim().slice(0, 200);
  const titleAr = typeof req.body?.titleAr === "string" && req.body.titleAr.trim()
    ? req.body.titleAr.trim().slice(0, 200)
    : null;
  const posterUrl = typeof req.body?.posterUrl === "string" && /^https?:\/\//i.test(req.body.posterUrl.trim())
    ? req.body.posterUrl.trim().slice(0, 600)
    : null;
  const normalizedTitle = normalizeAlertTitle(titleAr || title);
  const scope = getRequestAppScope(req);
  const resolvedUserId =
    getMobileUserId(req) ||
    (req.session as any)?.userId ||
    (req.session as any)?.emailUserId ||
    null;

  try {
    const existing = await sbSelect<EpisodeAlertRow>(
      EPISODE_ALERTS_TABLE,
      {
        token: `eq.${token}`,
        content_kind: `eq.${contentKind}`,
        content_key: `eq.${contentKey}`,
        app_scope: `eq.${scope}`,
      },
      { limit: 1, strict: true },
    );
    const shouldEnable = typeof req.body?.enabled === "boolean"
      ? req.body.enabled
      : existing.length === 0;

    if (!shouldEnable) {
      await sbDelete(EPISODE_ALERTS_TABLE, {
        token: `eq.${token}`,
        content_kind: `eq.${contentKind}`,
        content_key: `eq.${contentKey}`,
        app_scope: `eq.${scope}`,
      });
      return res.json({ ok: true, subscribed: false });
    }

    // Ensure token is active in mobile_push_tokens so alerts always deliver
    const toggleChannelId = sanitizeChannelId(req.body?.channelId);
    await sbUpsert(
      "mobile_push_tokens",
      {
        token,
        app_scope: scope,
        ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
        platform: isExpoToken(token) ? "ios" : "android",
        ...(toggleChannelId ? { channel_id: toggleChannelId } : {}),
        last_seen_at: new Date().toISOString(),
        disabled_at: null,
      },
      "token",
    ).catch(() => {});

    const saved = await sbUpsert<EpisodeAlertRow>(
      EPISODE_ALERTS_TABLE,
      {
        token,
        app_scope: scope,
        ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
        content_kind: contentKind,
        content_key: contentKey,
        ...(animeId ? { anime_id: animeId } : {}),
        title,
        ...(titleAr ? { title_ar: titleAr } : {}),
        normalized_title: normalizedTitle,
        ...(posterUrl ? { poster_url: posterUrl } : {}),
      },
      "token,content_kind,content_key",
    );
    if (!saved) {
      return res.status(503).json({ error: "Could not save alert" });
    }
    return res.json({ ok: true, subscribed: true });
  } catch (error: any) {
    console.error("[push] POST /push/alerts/toggle failed:", error?.message || String(error));
    return res.status(503).json({ error: "Could not update alert" });
  }
});

const testPushCooldown = new Map<string, number>();

router.get(["/push/diagnostics", "/diagnostics"], async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`push-diag:${ip}`, 30, 5 * 60_000)) {
    return res.status(429).json({ error: "Too many diagnostics requests" });
  }
  const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
  if (!validToken(token)) {
    return res.status(400).json({ error: "Invalid push token" });
  }
  try {
    const [tokenRows, alertRows, deliveryRows] = await Promise.all([
      sbSelect<PushTokenRow>("mobile_push_tokens", { token: `eq.${token}` }, { limit: 1 }),
      sbSelect<EpisodeAlertRow>(EPISODE_ALERTS_TABLE, { token: `eq.${token}` }, { limit: 500 }),
      sbSelect<PushDeliveryRow>(PUSH_DELIVERIES_TABLE, { token: `eq.${token}`, order: "id.desc" }, { limit: 1 }),
    ]);
    const row = tokenRows[0];
    const lastDelivery = deliveryRows[0];
    return res.json({
      ok: true,
      registered: Boolean(row),
      active: Boolean(row && !row.disabled_at),
      channelId: resolveDeviceChannelId(row?.channel_id),
      alertsCount: alertRows.length,
      lastSeenAt: row?.last_seen_at || null,
      lastDeliveryStatus: lastDelivery?.status || null,
      lastDeliveryAt: lastDelivery?.created_at || null,
    });
  } catch (error: any) {
    console.error("[push] GET /push/diagnostics failed:", error?.message || String(error));
    return res.status(503).json({ error: "Diagnostics unavailable" });
  }
});

router.post(["/push/test-delayed", "/test-delayed"], async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`push-test:${ip}`, 10, 10 * 60_000)) {
    return res.status(429).json({ error: "محاولات اختبار كثيرة، انتظر قليلاً" });
  }
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!validToken(token)) {
    return res.status(400).json({ error: "Invalid push token" });
  }
  const now = Date.now();
  const prevAt = testPushCooldown.get(token) || 0;
  if (now - prevAt < 12_000) {
    const waitSec = Math.ceil((12_000 - (now - prevAt)) / 1000);
    return res.status(429).json({ error: `انتظر ${waitSec} ثوانٍ قبل اختبار جديد` });
  }
  testPushCooldown.set(token, now);
  if (testPushCooldown.size > 2000) {
    for (const [k, ts] of testPushCooldown.entries()) {
      if (now - ts > 60_000) testPushCooldown.delete(k);
    }
  }

  const rawDelay = Number(req.body?.delaySeconds ?? 10);
  const delaySeconds = Number.isFinite(rawDelay) ? Math.min(30, Math.max(0, Math.trunc(rawDelay))) : 10;
  const reqChannel = sanitizeChannelId(req.body?.channelId);

  let storedChannel: string | null = null;
  try {
    const rows = await sbSelect<PushTokenRow>("mobile_push_tokens", { token: `eq.${token}` }, { limit: 1 });
    storedChannel = rows[0]?.channel_id || null;
    if (reqChannel) {
      await sbUpsert(
        "mobile_push_tokens",
        {
          token,
          platform: isExpoToken(token) ? "ios" : "android",
          channel_id: reqChannel,
          last_seen_at: new Date().toISOString(),
          disabled_at: null,
        },
        "token",
      ).catch(() => {});
    }
  } catch {}

  const channelId = resolveDeviceChannelId(reqChannel || storedChannel);
  const sendNow = async () => {
    const testPoster = DEFAULT_NOTIFICATION_POSTER_URL;
    const isFilmScope = getRequestAppScope(req) === "film";
    const payload = {
      title: isFilmScope
        ? "🔔 اختبار إشعارات الخلفية · NOVA FILM"
        : "🔔 اختبار إشعارات الخلفية · Anime NOVA",
      body: "ممتاز! الإشعارات تعمل بنغمة واهتزاز خفيف مع البوستر حتى عند إغلاق التطبيق 🎉",
      channelId,
      sound: "default",
      tag: `nova-test-${Date.now()}`,
      richContent: { image: testPoster },
      data: { type: "push-test", channelId, poster: testPoster },
    };
    if (isExpoToken(token)) {
      await postExpoJson(EXPO_PUSH_URL, [{ ...payload, to: token }], "ticket").catch(() => {});
    } else {
      const result = await sendFcmMessage(token, payload);
      console.info(`[push] delayed test push token_suf=${token.slice(-6)} channel=${channelId} ok=${result.ok}${result.ok ? "" : ` code=${result.code}`}`);
    }
  };

  if (delaySeconds === 0) {
    await sendNow();
    return res.json({ ok: true, scheduledInSeconds: 0, channelId });
  }
  setTimeout(() => {
    void sendNow().catch((err) => {
      console.warn("[push] delayed test push failed:", err instanceof Error ? err.message : String(err));
    });
  }, delaySeconds * 1000);
  return res.json({ ok: true, scheduledInSeconds: delaySeconds, channelId });
});

async function disableToken(token: string): Promise<boolean> {
  const updated = await sbPatch("mobile_push_tokens", { token: `eq.${token}` }, {
    disabled_at: new Date().toISOString(),
  });
  return Boolean(updated);
}

function retryDelay(attempt: number): number {
  const base = Math.min(30_000 * 2 ** Math.min(Math.max(attempt - 1, 0), 11), MAX_RETRY_DELAY_MS);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

function retryAt(attempt: number, delayOverride?: number): string {
  return new Date(Date.now() + (delayOverride ?? retryDelay(attempt))).toISOString();
}

function cleanErrorCode(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value)
    ? value
    : "UnknownExpoError";
}

function isRetryableExpoError(code: string): boolean {
  return TRANSIENT_EXPO_ERRORS.has(code);
}

async function patchDelivery(row: PushDeliveryRow, values: Record<string, unknown>): Promise<boolean> {
  const updated = await sbPatch<PushDeliveryRow>(
    PUSH_DELIVERIES_TABLE,
    { id: `eq.${row.id}` },
    { ...values, updated_at: new Date().toISOString() },
  );
  return Boolean(updated);
}

async function postExpoJson(url: string, payload: unknown, stage: "ticket" | "receipt") {
  let lastStatus = 0;
  let lastError = "NetworkError";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      lastStatus = response.status;
      if (response.ok) {
        try {
          return { ok: true as const, status: response.status, body: await response.json() as any };
        } catch {
          lastError = "InvalidExpoResponse";
        }
      } else {
        lastError = `HTTP${response.status}`;
        if (response.status < 500 && response.status !== 429) {
          return { ok: false as const, status: response.status, error: lastError, retryable: false };
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? cleanErrorCode(error.name === "TimeoutError" ? "ETIMEDOUT" : error.name) : "NetworkError";
    }

    if (attempt < 3) {
      console.warn(`[push] Expo ${stage} temporary failure attempt=${attempt}/3 status=${lastStatus || "network"} error=${lastError}`);
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
    }
  }
  return {
    ok: false as const,
    status: lastStatus,
    error: lastError,
    retryable: lastStatus === 0 || lastStatus === 429 || lastStatus >= 500 || lastError === "InvalidExpoResponse",
  };
}

async function deferDelivery(
  row: PushDeliveryRow,
  code: string,
  options: { status?: DeliveryStatus; delayMs?: number; clearTicket?: boolean } = {},
): Promise<void> {
  const attempts = (row.attempts || 0) + 1;
  const requestedStatus = options.status || (isRetryableExpoError(code) ? "retry" : "failed");
  const status: DeliveryStatus = attempts >= 12 && requestedStatus === "retry" ? "failed" : requestedStatus;
  const updated = await patchDelivery(row, {
    status,
    attempts,
    last_error: code,
    next_attempt_at: status === "failed" ? null : retryAt(attempts, options.delayMs),
    ...(options.clearTicket ? { ticket_id: null } : {}),
  });
  if (!updated) console.error(`[push] database failed to persist retry state error=${code}`);
  console.warn(`[push] delivery deferred status=${status} error=${code} attempt=${attempts}`);
}

async function disableDeliveryToken(row: PushDeliveryRow, code: string): Promise<void> {
  const disabled = await disableToken(row.token);
  const updated = await patchDelivery(row, {
    status: "invalid_token",
    last_error: disabled ? code : `${code}_database_retry`,
    next_attempt_at: disabled ? null : retryAt((row.attempts || 0) + 1, 5 * 60_000),
  });
  if (!disabled || !updated) {
    console.error(`[push] failed to disable invalid token at database stage; token suffix=${row.token.slice(-6)}`);
  } else {
    console.warn(`[push] invalid token disabled error=${code}`);
  }
}

async function sendTicketBatch(rows: PushDeliveryRow[]): Promise<void> {
  if (!rows.length) return;
  const messages = rows.map((row) => ({
    ...JSON.parse(row.payload_json),
    to: row.token,
  }));
  const response = await postExpoJson(EXPO_PUSH_URL, messages, "ticket");
  if (!response.ok) {
    for (const row of rows) {
      await deferDelivery(row, response.error, {
        status: response.retryable ? "retry" : "failed",
      });
    }
    console.warn(`[push] Expo ticket request failed status=${response.status || "network"} batch=${rows.length}`);
    return;
  }

  const tickets = Array.isArray(response.body?.data) ? response.body.data : [];
  if (tickets.length !== rows.length) {
    console.warn(`[push] Expo ticket count mismatch received=${tickets.length} expected=${rows.length}`);
  }
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const ticket = tickets[index];
    if (ticket?.status === "ok" && typeof ticket.id === "string" && ticket.id) {
      const saved = await patchDelivery(row, {
        status: "ticket_pending",
        ticket_id: ticket.id,
        attempts: (row.attempts || 0) + 1,
        next_attempt_at: new Date(Date.now() + RECEIPT_DELAY_MS).toISOString(),
        last_error: null,
      });
      if (!saved) console.error("[push] database failed to save Expo ticket; retrying delivery row");
      else console.info("[push] Expo ticket accepted; receipt check scheduled");
      continue;
    }

    const code = cleanErrorCode(ticket?.details?.error || ticket?.message);
    if (code === "DeviceNotRegistered") {
      await disableDeliveryToken(row, code);
    } else if (isRetryableExpoError(code) || !ticket) {
      await deferDelivery(row, code === "UnknownExpoError" ? "MissingExpoTicket" : code, { status: "retry" });
    } else {
      await deferDelivery(row, code, { status: "failed" });
    }
  }
}

async function sendFcmDelivery(row: PushDeliveryRow): Promise<void> {
  let payload: Parameters<typeof sendFcmMessage>[1];
  try {
    payload = JSON.parse(row.payload_json) as Parameters<typeof sendFcmMessage>[1];
  } catch {
    await deferDelivery(row, "FCM_INVALID_QUEUED_PAYLOAD", { status: "failed" });
    return;
  }

  const result = await sendFcmMessage(row.token, payload);
  if (result.ok) {
    const saved = await patchDelivery(row, {
      status: "sent",
      attempts: (row.attempts || 0) + 1,
      next_attempt_at: null,
      last_error: null,
    });
    if (saved) console.info("[push] FCM accepted notification for delivery");
    else console.error("[push] database failed to persist FCM acceptance");
    return;
  }

  if (result.invalidToken) {
    await disableDeliveryToken(row, result.code);
    return;
  }
  await deferDelivery(row, result.code, {
    status: result.retryable ? "retry" : "failed",
  });
}

async function sendFcmBatch(rows: PushDeliveryRow[]): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += 10) {
    await Promise.all(rows.slice(offset, offset + 10).map((row) => sendFcmDelivery(row)));
  }
}

async function processTicketReceipts(rows: PushDeliveryRow[]): Promise<void> {
  const withTickets = rows.filter((row) => row.ticket_id);
  for (let offset = 0; offset < withTickets.length; offset += 1000) {
    const batch = withTickets.slice(offset, offset + 1000);
    const response = await postExpoJson(
      EXPO_RECEIPTS_URL,
      { ids: batch.map((row) => row.ticket_id) },
      "receipt",
    );
    if (!response.ok) {
      for (const row of batch) {
        if (response.retryable) {
          await patchDelivery(row, {
            status: "ticket_pending",
            next_attempt_at: retryAt((row.attempts || 0) + 1),
            last_error: response.error,
          });
        } else {
          await patchDelivery(row, { status: "failed", next_attempt_at: null, last_error: response.error });
        }
      }
      console.warn(`[push] Expo receipt request failed status=${response.status || "network"} batch=${batch.length}`);
      continue;
    }

    const receipts = response.body?.data || {};
    for (const row of batch) {
      const receipt = row.ticket_id ? receipts[row.ticket_id] : null;
      if (!receipt) {
        const age = Date.now() - new Date(row.created_at).getTime();
        if (age >= 24 * 60 * 60_000) {
          await patchDelivery(row, { status: "failed", next_attempt_at: null, last_error: "ExpoReceiptExpired" });
          console.error("[push] Expo receipt missing beyond retention window; delivery marked failed");
        } else {
          await patchDelivery(row, {
            status: "ticket_pending",
            next_attempt_at: retryAt((row.attempts || 0) + 1, 5 * 60_000),
            last_error: "ExpoReceiptNotReady",
          });
          console.info("[push] Expo receipt not ready; another receipt check is scheduled");
        }
        continue;
      }

      if (receipt.status === "ok") {
        const updated = await patchDelivery(row, {
          status: "sent",
          next_attempt_at: null,
          last_error: null,
        });
        if (updated) console.info("[push] Expo receipt accepted by FCM/APNs");
        else console.error("[push] database failed to persist successful Expo receipt");
        continue;
      }

      const code = cleanErrorCode(receipt.details?.error || receipt.message);
      if (code === "DeviceNotRegistered") {
        await disableDeliveryToken(row, code);
      } else if (isRetryableExpoError(code)) {
        await deferDelivery(row, code, { clearTicket: true });
      } else {
        await deferDelivery(row, code, { status: "failed", clearTicket: true });
      }
    }
  }
}

let pushCycle: Promise<void> | null = null;

async function processPushCycle(): Promise<void> {
  const now = new Date().toISOString();
  const dueTickets = await sbSelect<PushDeliveryRow>(
    PUSH_DELIVERIES_TABLE,
    {
      status: "eq.ticket_pending",
      next_attempt_at: `lte.${now}`,
      order: "next_attempt_at.asc",
    },
    { limit: 1000, strict: true },
  );
  await processTicketReceipts(dueTickets);

  const dueSends = await sbSelect<PushDeliveryRow>(
    PUSH_DELIVERIES_TABLE,
    {
      status: "in.(queued,retry)",
      next_attempt_at: `lte.${now}`,
      order: "next_attempt_at.asc",
    },
    { limit: 1000, strict: true },
  );
  const expoRows = dueSends.filter((row) => isExpoToken(row.token));
  const fcmRows = dueSends.filter((row) => !isExpoToken(row.token));
  for (let offset = 0; offset < expoRows.length; offset += 100) {
    await sendTicketBatch(expoRows.slice(offset, offset + 100));
  }
  await sendFcmBatch(fcmRows);

  const invalidRows = await sbSelect<PushDeliveryRow>(
    PUSH_DELIVERIES_TABLE,
    {
      status: "eq.invalid_token",
      next_attempt_at: `lte.${now}`,
    },
    { limit: 100, strict: true },
  );
  for (const row of invalidRows) {
    const disabled = await disableToken(row.token);
    await patchDelivery(row, {
      next_attempt_at: disabled ? null : retryAt((row.attempts || 0) + 1, 5 * 60_000),
      last_error: disabled ? row.last_error : "DeviceNotRegistered_database_retry",
    });
  }
}

async function runPushCycle(): Promise<void> {
  if (pushCycle) return pushCycle;
  pushCycle = processPushCycle()
    .catch((error) => {
      console.error("[push] delivery worker failed at database/provider stage:", error instanceof Error ? error.message : String(error));
    })
    .finally(() => {
      pushCycle = null;
    });
  return pushCycle;
}

export function startPushDeliveryWorker(): void {
  console.info("[push] durable Expo ticket/receipt + FCM delivery worker started interval_seconds=60");
  void runPushCycle();
  setInterval(() => void runPushCycle(), 60_000);
}

export async function sendMobilePushDetailed(input: {
  title: string;
  body: string;
  posterUrl?: string;
  category?: string;
  userId?: string;
  targetTokens?: string[];
  excludeTokens?: Set<string>;
  data?: Record<string, unknown>;
  eventKey?: string;
  appScope?: AppScope;
}): Promise<PushDeliverySummary> {
  const eventKey = input.eventKey || `push:${randomUUID()}`;
  let rows: PushTokenRow[] = [];
  try {
    for (let offset = 0; ; offset += 1000) {
      const page = await sbSelect<PushTokenRow>(
        "mobile_push_tokens",
        {
          disabled_at: "is.null",
          app_scope: `eq.${input.appScope || "anime"}`,
          ...(input.userId ? { user_id: `eq.${input.userId}` } : {}),
          order: "token.asc",
        },
        { limit: 1000, offset, strict: true },
      );
      rows.push(...page);
      if (page.length < 1000) break;
    }
  } catch (error) {
    console.error(`[push] token database query failed event=${eventKey}:`, error instanceof Error ? error.message : String(error));
    return { eventKey, targets: 0, delivered: 0, pending: 1, failed: 0, queueReady: false, complete: false };
  }

  const targetSet = Array.isArray(input.targetTokens) ? new Set(input.targetTokens) : null;
  const excludeSet = input.excludeTokens;
  let filteredRows = rows.filter((row) => {
    if (targetSet && !targetSet.has(row.token)) return false;
    if (excludeSet && excludeSet.has(row.token)) return false;
    return true;
  });
  const pushScope: AppScope = input.appScope || "anime";
  const pushCategory = normalizePushCategory(input.category, pushScope);
  if (pushCategory && filteredRows.length > 0) {
    const mutedMap = await loadMutedCategoriesMap(filteredRows.map((r) => r.token), pushScope);
    filteredRows = filteredRows.filter((row) => !isTokenMutedForCategory(mutedMap.get(row.token), pushCategory, pushScope));
  }
  const validRows = filteredRows.filter((row) => validToken(row.token));
  const invalidRows = rows.filter((row) => !validToken(row.token));
  for (const row of invalidRows) {
    const disabled = await disableToken(row.token);
    console.warn(`[push] invalid stored token ${disabled ? "disabled" : "could not be disabled"} suffix=${String(row.token).slice(-6)}`);
  }
  if (!validRows.length) {
    console.info(`[push] no active target devices event=${eventKey}${pushCategory ? ` category=${pushCategory}` : ""}`);
    return { eventKey, targets: 0, delivered: 0, pending: 0, failed: 0, queueReady: true, complete: true };
  }

  const resolvedPosterUrl = resolvePublicNotificationPosterUrl(input.posterUrl) || DEFAULT_NOTIFICATION_POSTER_URL;
  const mergedData: Record<string, unknown> = {
    ...(input.data || {}),
    ...(resolvedPosterUrl ? { poster: resolvedPosterUrl } : {}),
    ...(pushCategory ? { pushCategory } : {}),
  };
  const basePayload = {
    sound: "default",
    title: input.title,
    body: input.body,
    tag: eventKey.slice(0, 80),
    ...(resolvedPosterUrl ? { richContent: { image: resolvedPosterUrl } } : {}),
    data: mergedData,
  };
  try {
    for (let offset = 0; offset < validRows.length; offset += 100) {
      const batch = validRows.slice(offset, offset + 100).map((row) => ({
        event_key: eventKey,
        token: row.token,
        payload_json: JSON.stringify({
          ...basePayload,
          channelId: resolveDeviceChannelId(row.channel_id),
        }),
        status: "queued",
        attempts: 0,
        next_attempt_at: new Date().toISOString(),
      }));
      const inserted = await sbInsertIgnore(PUSH_DELIVERIES_TABLE, batch, "event_key,token");
      if (!inserted) {
        const existing = await sbSelect<PushDeliveryRow>(
          PUSH_DELIVERIES_TABLE,
          {
            event_key: `eq.${eventKey}`,
            token: `in.(${batch.map((row) => row.token).join(",")})`,
          },
          { limit: batch.length, strict: true },
        );
        if (existing.length < batch.length) throw new Error("Push delivery batch could not be queued");
      }
    }
  } catch (error) {
    console.error(`[push] delivery queue/database failed event=${eventKey}:`, error instanceof Error ? error.message : String(error));
    return { eventKey, targets: validRows.length, delivered: 0, pending: validRows.length, failed: 0, queueReady: false, complete: false };
  }

  console.info(`[push] database queue ready event=${eventKey} devices=${validRows.length}`);
  await runPushCycle();
  try {
    const deliveries: PushDeliveryRow[] = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await sbSelect<PushDeliveryRow>(
        PUSH_DELIVERIES_TABLE,
        { event_key: `eq.${eventKey}`, order: "id.asc" },
        { limit: 1000, offset, strict: true },
      );
      deliveries.push(...page);
      if (page.length < 1000) break;
    }
    const delivered = deliveries.filter((row) => row.status === "sent").length;
    const pending = deliveries.filter((row) => ["queued", "retry", "ticket_pending"].includes(row.status)).length
      + Math.max(validRows.length - deliveries.length, 0);
    const failed = deliveries.filter((row) => row.status === "failed").length;
    return {
      eventKey,
      targets: validRows.length,
      delivered,
      pending,
      failed,
      queueReady: true,
      complete: pending === 0 && failed === 0 && deliveries.length >= validRows.length,
    };
  } catch (error) {
    console.error(`[push] delivery status query failed event=${eventKey}:`, error instanceof Error ? error.message : String(error));
    return { eventKey, targets: validRows.length, delivered: 0, pending: validRows.length, failed: 0, queueReady: true, complete: false };
  }
}

export async function sendMobilePush(input: Parameters<typeof sendMobilePushDetailed>[0]): Promise<number> {
  const result = await sendMobilePushDetailed(input);
  return result.delivered;
}

export async function sendSubscribedAlertPush(input: {
  contentKind: string;
  contentKey?: string;
  animeId?: number;
  title: string;
  titleAr?: string;
  english?: string;
  episode: number;
  isMovie?: boolean;
  posterUrl?: string;
  eventKey: string;
  sectionLabel?: string;
  routeData?: Record<string, string | number | boolean>;
  appScope?: AppScope;
}): Promise<{ matchedTokens: string[]; summary: PushDeliverySummary | null }> {
  const kind = normalizeAlertKind(input.contentKind);
  const eventKeyNorm = normalizeAlertContentKey(kind, input.contentKey);
  const eventSd2Bare = stripSd2Prefix(eventKeyNorm);
  const eventTitles = new Set(
    [input.titleAr, input.title, input.english]
      .map((t) => normalizeAlertTitle(t))
      .filter((t) => t.length >= 4),
  );

  let allAlerts: EpisodeAlertRow[] = [];
  try {
    for (let offset = 0; ; offset += 1000) {
      const page = await sbSelect<EpisodeAlertRow>(
        EPISODE_ALERTS_TABLE,
        { app_scope: `eq.${input.appScope || "anime"}`, order: "id.asc" },
        { limit: 1000, offset, strict: true },
      );
      allAlerts.push(...page);
      if (page.length < 1000) break;
    }
  } catch (error) {
    console.warn("[push] episode alerts lookup failed:", error instanceof Error ? error.message : String(error));
    return { matchedTokens: [], summary: null };
  }

  const matchedTokens = new Set<string>();
  const isEventAnimeFamily = kind === "anime" || kind === "donghua";
  const isEventMangaFamily = kind === "manga";
  for (const alert of allAlerts) {
    if (!validToken(alert.token)) continue;
    const alertKind = normalizeAlertKind(alert.content_kind);
    const alertKey = normalizeAlertContentKey(alertKind, alert.content_key);
    const alertIsAnimeFamily = alertKind === "anime" || alertKind === "donghua";
    const alertIsMangaFamily = alertKind === "manga";

    if (isEventAnimeFamily && alertIsAnimeFamily && input.animeId && Number(alert.anime_id) === Number(input.animeId)) {
      matchedTokens.add(alert.token);
      continue;
    }
    if (alertKind === kind && alertKey && eventKeyNorm && alertKey === eventKeyNorm) {
      matchedTokens.add(alert.token);
      continue;
    }
    if (isEventAnimeFamily && alertIsAnimeFamily && alertKey && eventKeyNorm && alertKey === eventKeyNorm) {
      matchedTokens.add(alert.token);
      continue;
    }
    if (
      (alertKind === "dubbed" || alertKind === "stardima") &&
      (kind === "dubbed" || kind === "stardima") &&
      eventSd2Bare &&
      stripSd2Prefix(alertKey) === eventSd2Bare
    ) {
      matchedTokens.add(alert.token);
      continue;
    }
    if (
      alertIsAnimeFamily === isEventAnimeFamily &&
      alertIsMangaFamily === isEventMangaFamily &&
      eventTitles.size > 0
    ) {
      const alertTitles = [
        alert.normalized_title,
        normalizeAlertTitle(alert.title_ar),
        normalizeAlertTitle(alert.title),
      ].filter((t) => t.length >= 4);
      if (alertTitles.some((t) => eventTitles.has(t))) {
        matchedTokens.add(alert.token);
      }
    }
  }

  const tokens = Array.from(matchedTokens);
  if (!tokens.length) {
    return { matchedTokens: [], summary: null };
  }

  const displayTitle = String(input.titleAr || input.title || "عملك المفضّل").trim();
  const isManga = kind === "manga";
  const resolvedPoster = resolvePublicNotificationPosterUrl(input.posterUrl);
  const category = normalizePushCategory(kind, input.appScope || "anime") || (input.appScope === "film" ? "film" : "anime");
  const body = isManga
    ? `📖 ${input.sectionLabel ? `${input.sectionLabel} · ` : ""}الفصل ${input.episode} متاح الآن — اضغط للقراءة`
    : input.isMovie
      ? `🎬 ${input.sectionLabel ? `${input.sectionLabel} · ` : ""}الفيلم متاح الآن للمشاهدة`
      : `🎬 ${input.sectionLabel ? `${input.sectionLabel} · ` : ""}الحلقة ${input.episode} متاحة الآن — اضغط للمشاهدة`;

  const summary = await sendMobilePushDetailed({
    title: isManga ? `🔔 فصل جديد · ${displayTitle}` : `🔔 حلقة جديدة · ${displayTitle}`,
    body,
    posterUrl: resolvedPoster,
    category,
    targetTokens: tokens,
    appScope: input.appScope || "anime",
    eventKey: `bell:${input.eventKey}`,
    data: {
      type: "episode-alert",
      contentKind: kind,
      contentKey: eventKeyNorm,
      ...(kind === "donghua" ? { isDonghua: true } : {}),
      ...(input.animeId ? { animeId: input.animeId } : {}),
      ...(isManga ? { chapter: input.episode } : {}),
      episode: input.episode,
      title: displayTitle,
      poster: resolvedPoster || "",
      ...(input.routeData || {}),
    },
  });
  console.info(`[push] 🔔 bell alert queued event=bell:${input.eventKey} subscribers=${tokens.length} delivered=${summary.delivered}`);
  return { matchedTokens: tokens, summary };
}

export async function sendNewEpisodePushDetailed(input: {
  animeId: number;
  title: string;
  romaji?: string;
  english?: string;
  episode: number;
  posterUrl?: string;
  isDonghua?: boolean;
  eventKey?: string;
  excludeTokens?: Set<string>;
}): Promise<PushDeliverySummary> {
  const payload = buildAnimeOrDonghuaPushPayload(input);
  return sendMobilePushDetailed({
    title: payload.title,
    body: payload.body,
    posterUrl: payload.posterUrl,
    category: payload.category,
    excludeTokens: input.excludeTokens,
    eventKey: payload.eventKey,
    data: payload.data,
  });
}

export async function sendNewEpisodePush(input: {
  animeId: number;
  title: string;
  episode: number;
  posterUrl?: string;
  isDonghua?: boolean;
}): Promise<number> {
  const result = await sendNewEpisodePushDetailed(input);
  return result.delivered;
}

export async function sendNewMangaChapterPushDetailed(input: {
  mangaId: string;
  title: string;
  titleAr?: string;
  typeLabel?: string;
  source?: string;
  chapter?: number;
  chapterSlug?: string;
  chapterLabel?: string;
  posterUrl?: string;
  eventKey?: string;
  excludeTokens?: Set<string>;
}): Promise<PushDeliverySummary> {
  const payload = buildMangaPushPayload(input);
  return sendMobilePushDetailed({
    title: payload.title,
    body: payload.body,
    posterUrl: payload.posterUrl,
    category: payload.category,
    excludeTokens: input.excludeTokens,
    eventKey: payload.eventKey,
    data: payload.data,
  });
}

export async function sendNewDubbedEpisodePushDetailed(input: {
  contentKind?: string;
  dubbedKind?: string;
  source?: string;
  contentKey?: string;
  title: string;
  titleAr?: string;
  episode?: number;
  isMovie?: boolean;
  sectionLabel?: string;
  posterUrl?: string;
  slug?: string;
  dubbedSlug?: string;
  awKey?: string;
  awSeries?: string;
  sd2Slug?: string;
  provider?: string;
  showId?: string;
  epId?: string;
  providerTitleId?: string;
  eventKey?: string;
  excludeTokens?: Set<string>;
}): Promise<PushDeliverySummary> {
  const payload = buildDubbedPushPayload(input);
  return sendMobilePushDetailed({
    title: payload.title,
    body: payload.body,
    posterUrl: payload.posterUrl,
    category: payload.category,
    excludeTokens: input.excludeTokens,
    eventKey: payload.eventKey,
    data: payload.data,
  });
}

export async function sendNewsPushDetailed(input: {
  id?: string;
  title: string;
  description?: string;
  source?: string;
  url?: string;
  posterUrl?: string;
  eventKey?: string;
}): Promise<PushDeliverySummary> {
  const payload = buildNewsPushPayload(input);
  return sendMobilePushDetailed({
    title: payload.title,
    body: payload.body,
    posterUrl: payload.posterUrl,
    category: payload.category,
    eventKey: payload.eventKey,
    data: payload.data,
  });
}

export default router;