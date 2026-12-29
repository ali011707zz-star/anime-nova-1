import crypto from "crypto";
import { Router, type Request, type Response } from "express";
import {
  checkRateLimit,
  fetchExternalSafely,
  getClientIp,
  isSafeExternalUrl,
  isSafeExternalUrlResolved,
  isTrustedInternalRequest,
  validateAnonToken,
  validateDownloadToken,
} from "../lib/security.js";

const router = Router();

const TICKET_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MANIFEST_CACHE_TTL_MS = 30_000; // 30s warm cache for instant 1DM handoff
const MAX_ROOT_TICKETS = 2500;
const MAX_CHILD_TICKETS = 40000;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const TICKET_ID_RE = /^[A-Za-z0-9_-]{12,32}$/;

// Strictly allowlisted first-party loopback media proxy routes.
// Arbitrary internal paths (admin, relay, auth, etc.) are never permitted.
const ALLOWED_INTERNAL_MEDIA_PATH_RE =
  /^\/api\/(?:tg-media\/stream\/[A-Za-z0-9_-]{1,80}|(?:anime|animation)\/(?:video-proxy|hls-proxy|download-mp4)|dubbed\/stream|aw-dubbed\/mf-stream)$/;

const STRIP_INTERNAL_PARAMS = new Set([
  "dlToken",
  "downloadToken",
  "_tok",
  "directSegs",
  "prepare",
]);

type TicketKind = "mp4" | "hls" | "seg";

type TicketEntry = {
  id: string;
  parentId: string;
  isInternal: boolean;
  targetUrl: string;
  kind: TicketKind;
  filename: string;
  ref: string;
  ua: string;
  exp: number;
  createdAt: number;
  cachedManifest?: {
    body: string;
    finalUrl: string;
    exp: number;
  };
  childMap?: Map<string, string>;
};

const tickets = new Map<string, TicketEntry>();
let rootCount = 0;

function getInternalPort(): number {
  const n = Number(process.env.PORT || 5000);
  return Number.isFinite(n) && n > 0 ? n : 5000;
}

function getPublicOrigin(): string {
  const domain = String(process.env.APP_DOMAIN || "anime-nova.top").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return `https://${domain || "anime-nova.top"}`;
}

function isOwnHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  const domain = String(process.env.APP_DOMAIN || "anime-nova.top").trim().toLowerCase();
  return (
    h === domain ||
    h === "anime-nova.top" ||
    h === "www.anime-nova.top" ||
    h === "127.0.0.1" ||
    h === "localhost"
  );
}

function mintId(): string {
  return crypto.randomBytes(12).toString("base64url");
}

function sanitizeDisplayFilename(raw: unknown, kind: "mp4" | "hls"): string {
  const ext = ".mp4";
  const cleaned = String(raw || "")
    .trim()
    .replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 120);
  const base = cleaned || "nova-episode";
  if (/\.mp4$/i.test(base)) return base;
  return `${base.replace(/\.m3u8$/i, "")}${ext}`;
}

function buildUrlFileName(raw: unknown, kind: "mp4" | "hls"): string {
  const ext = kind === "hls" ? ".m3u8" : ".mp4";
  const ascii = String(raw || "")
    .replace(/\.mp4$/i, "")
    .replace(/\.m3u8$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  const stem = ascii && ascii.length >= 2 ? ascii : "video";
  return `${stem}${ext}`;
}

function formatSafeAttachmentDisposition(displayName: string): string {
  const base = displayName || "nova-episode.mp4";
  const withExt = /\.mp4$/i.test(base) ? base : `${base}.mp4`;
  const asciiFallback = withExt.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "") || "nova-episode.mp4";
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(withExt)}`;
}

function sanitizeReferer(raw: unknown): string {
  const v = String(raw || "").trim();
  if (!v || v.length > 1024 || /[\r\n]/.test(v)) return "";
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.toString();
  } catch {
    return "";
  }
}

function sanitizeUa(raw: unknown): string {
  const v = String(raw || "").trim().replace(/[\r\n]+/g, " ").slice(0, 256);
  return v;
}

function pruneTickets(now = Date.now()): void {
  // Remove expired entries first
  for (const [id, entry] of tickets) {
    if (entry.exp <= now || (entry.parentId !== entry.id && !tickets.has(entry.parentId))) {
      tickets.delete(id);
      if (entry.parentId === entry.id && rootCount > 0) rootCount--;
    }
  }
  // Evict oldest root tickets if still above cap
  if (rootCount > MAX_ROOT_TICKETS) {
    for (const [id, entry] of tickets) {
      if (rootCount <= MAX_ROOT_TICKETS) break;
      if (entry.parentId === entry.id) {
        tickets.delete(id);
        rootCount--;
      }
    }
  }
  // Evict oldest child tickets if still above cap
  if (tickets.size > MAX_CHILD_TICKETS) {
    for (const [id, entry] of tickets) {
      if (tickets.size <= MAX_CHILD_TICKETS) break;
      if (entry.parentId !== entry.id) {
        tickets.delete(id);
      }
    }
  }
}

const cleanupTimer = setInterval(() => pruneTickets(), 5 * 60_000);
cleanupTimer.unref?.();

function normalizeInternalUrl(rawUrl: string): { isInternal: true; url: string; pathname: string } | null {
  const port = getInternalPort();
  let parsed: URL;
  try {
    if (rawUrl.startsWith("/")) {
      parsed = new URL(rawUrl, `http://127.0.0.1:${port}`);
    } else {
      const tmp = new URL(rawUrl);
      if (!isOwnHost(tmp.hostname)) return null;
      parsed = new URL(tmp.pathname + tmp.search, `http://127.0.0.1:${port}`);
    }
  } catch {
    return null;
  }
  if (!ALLOWED_INTERNAL_MEDIA_PATH_RE.test(parsed.pathname)) {
    return null;
  }
  for (const param of STRIP_INTERNAL_PARAMS) {
    parsed.searchParams.delete(param);
  }
  return {
    isInternal: true,
    url: `http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`,
    pathname: parsed.pathname,
  };
}

function buildUpstreamHeaders(entry: { isInternal: boolean; ref: string; ua: string }, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = {};
  if (entry.isInternal) {
    h["x-internal"] = "1";
  } else {
    h["User-Agent"] = entry.ua || "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
    if (entry.ref) {
      h["Referer"] = entry.ref;
      try {
        h["Origin"] = new URL(entry.ref).origin;
      } catch {}
    }
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v) h[k] = v;
    }
  }
  return h;
}

async function fetchTicketTarget(
  entry: { isInternal: boolean; targetUrl: string; ref: string; ua: string },
  opts: { method?: "GET" | "HEAD"; headers?: Record<string, string>; signal?: AbortSignal },
): Promise<globalThis.Response> {
  const method = opts.method || "GET";
  const headers = buildUpstreamHeaders(entry, opts.headers);
  if (entry.isInternal) {
    return fetch(entry.targetUrl, {
      method,
      headers,
      redirect: "manual",
      signal: opts.signal,
    });
  }
  return fetchExternalSafely(entry.targetUrl, {
    method,
    headers,
    signal: opts.signal,
  });
}

function guessChildFile(targetUrl: string, isKey: boolean, isPlaylist: boolean): string {
  if (isPlaylist) return "p.m3u8";
  if (isKey) return "k.key";
  try {
    const u = new URL(targetUrl);
    const p = u.pathname.toLowerCase();
    if (p.endsWith(".m4s")) return "s.m4s";
    if (p.endsWith(".mp4")) return "s.mp4";
    if (p.endsWith(".aac")) return "s.aac";
    if (p.endsWith(".vtt")) return "s.vtt";
    if (p.endsWith(".key")) return "k.key";
  } catch {}
  return "s.ts";
}

function registerChildTicket(
  root: TicketEntry,
  resolvedRawUrl: string,
  hint: { isKey?: boolean; isPlaylist?: boolean },
): string | null {
  const trimmed = resolvedRawUrl.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("skd:")) {
    return trimmed;
  }

  let isInternal = false;
  let finalTarget = trimmed;
  let isPlaylist = Boolean(hint.isPlaylist);

  // Check if resolved URI points to our own internal loopback media proxy
  const internal = normalizeInternalUrl(trimmed);
  if (internal) {
    isInternal = true;
    finalTarget = internal.url;
    if (internal.pathname.endsWith("/hls-proxy")) {
      isPlaylist = true;
    }
  } else {
    // Reject unsafe external schemes/private IPs at rewrite time too
    if (!isSafeExternalUrl(trimmed)) {
      return null;
    }
    try {
      const u = new URL(trimmed);
      if (u.pathname.toLowerCase().endsWith(".m3u8")) isPlaylist = true;
    } catch {
      return null;
    }
  }

  const key = `${isPlaylist ? "P" : hint.isKey ? "K" : "S"}:${finalTarget}`;
  if (!root.childMap) root.childMap = new Map();
  let childId = root.childMap.get(key);
  const existing = childId ? tickets.get(childId) : undefined;
  if (childId && existing && existing.exp > Date.now()) {
    const file = guessChildFile(finalTarget, Boolean(hint.isKey), isPlaylist);
    return `${getPublicOrigin()}/d/${childId}/${file}`;
  }

  if (tickets.size >= MAX_CHILD_TICKETS) {
    pruneTickets();
  }

  childId = mintId();
  const childEntry: TicketEntry = {
    id: childId,
    parentId: root.id,
    isInternal,
    targetUrl: finalTarget,
    kind: isPlaylist ? "hls" : "seg",
    filename: root.filename,
    ref: root.ref,
    ua: root.ua,
    exp: root.exp,
    createdAt: Date.now(),
  };
  tickets.set(childId, childEntry);
  root.childMap.set(key, childId);

  const file = guessChildFile(finalTarget, Boolean(hint.isKey), isPlaylist);
  return `${getPublicOrigin()}/d/${childId}/${file}`;
}

function rewriteManifestToOpaque(
  body: string,
  baseUrl: string,
  root: TicketEntry,
): string {
  const resolveAbs = (uri: string): string => {
    const trimmed = uri.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("skd:")) return trimmed;
    try {
      return new URL(trimmed, baseUrl).toString();
    } catch {
      return trimmed;
    }
  };

  return body
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (!trimmed.startsWith("#")) {
        const abs = resolveAbs(trimmed);
        const start = line.indexOf(trimmed);
        const opaque = registerChildTicket(root, abs, { isPlaylist: false });
        return opaque ? `${line.slice(0, start)}${opaque}` : line;
      }
      const isKeyTag = /^#EXT-X-KEY\b/i.test(trimmed);
      const isPlaylistTag = /^#EXT-X-I-FRAME-STREAM-INF\b/i.test(trimmed) || /^#EXT-X-MEDIA\b/i.test(trimmed);
      return line.replace(
        /(\bURI=)(["'])([^"']+)(\2)/gi,
        (_match, prefix: string, quote: string, uri: string, closingQuote: string) => {
          const abs = resolveAbs(uri);
          const opaque = registerChildTicket(root, abs, {
            isKey: isKeyTag,
            isPlaylist: isPlaylistTag && /\.m3u8(?:$|\?)/i.test(abs),
          });
          return opaque ? `${prefix}${quote}${opaque}${closingQuote}` : `${prefix}${quote}${uri}${closingQuote}`;
        },
      );
    })
    .join("\n");
}

function isAuthorizedMintRequest(req: Request): boolean {
  if (isTrustedInternalRequest(req)) return true;
  const tokH = req.headers["x-app-token"];
  const tok = Array.isArray(tokH) ? tokH[0] : String(tokH || "");
  if (tok && validateAnonToken(tok, "anime")) return true;
  const dlH = req.headers["x-download-token"];
  const dlTok = Array.isArray(dlH) ? dlH[0] : String(dlH || "");
  if (dlTok && validateDownloadToken(dlTok, "anime")) return true;
  return false;
}

function pipeNodeBody(body: ReadableStream<Uint8Array> | null, res: Response, abortCtrl: AbortController): Promise<void> {
  if (!body) {
    res.end();
    return Promise.resolve();
  }
  const reader = body.getReader();
  let closed = false;
  const onClose = () => {
    closed = true;
    try { abortCtrl.abort(); } catch {}
    try { reader.cancel().catch(() => {}); } catch {}
  };
  res.once("close", onClose);
  return (async () => {
    try {
      while (!closed) {
        const { done, value } = await reader.read();
        if (done || closed) break;
        if (value && value.byteLength > 0) {
          const canWrite = res.write(Buffer.from(value));
          if (!canWrite && !closed) {
            await new Promise<void>((resolve) => {
              const doneDrain = () => {
                res.off("drain", doneDrain);
                res.off("close", doneDrain);
                resolve();
              };
              res.once("drain", doneDrain);
              res.once("close", doneDrain);
            });
          }
        }
      }
      if (!closed && !res.writableEnded) res.end();
    } catch {
      if (!res.headersSent) {
        try { res.status(502).end(); } catch {}
      } else if (!res.writableEnded) {
        try { res.end(); } catch {}
      }
    } finally {
      res.off("close", onClose);
      try { reader.releaseLock(); } catch {}
    }
  })();
}

// ── POST /api/dl/ticket — mint an opaque, short-lived capability download URL ──
router.post("/api/dl/ticket", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");

  if (!isAuthorizedMintRequest(req)) {
    res.status(403).json({ ok: false, code: "INVALID_TOKEN", error: "Access denied." });
    return;
  }

  const ip = getClientIp(req);
  if (!isTrustedInternalRequest(req) && !checkRateLimit(`dlticket:${ip}`, 40, 60_000)) {
    res.status(429).json({ ok: false, code: "RATE_LIMITED", error: "Too many download requests." });
    return;
  }

  const body = (req.body && typeof req.body === "object") ? req.body as Record<string, unknown> : {};
  const rawTarget = String(body.targetUrl || "").trim();
  const requestedKind: "mp4" | "hls" = String(body.kind || "").trim().toLowerCase() === "hls" ? "hls" : "mp4";
  const wantPrepare = body.prepare === true;
  const rawRef = body.ref || (body.headers && typeof body.headers === "object"
    ? ((body.headers as Record<string, unknown>).Referer || (body.headers as Record<string, unknown>).referer)
    : "");
  const rawUa = body.headers && typeof body.headers === "object"
    ? ((body.headers as Record<string, unknown>)["User-Agent"] || (body.headers as Record<string, unknown>)["user-agent"])
    : "";

  if (!rawTarget || rawTarget.length > 4096) {
    res.status(400).json({ ok: false, code: "INVALID_TARGET", error: "Invalid target URL." });
    return;
  }

  const ref = sanitizeReferer(rawRef);
  const ua = sanitizeUa(rawUa);

  let isInternal = false;
  let targetUrl = "";
  let internalPath = "";

  const internalMatch = normalizeInternalUrl(rawTarget);
  if (internalMatch) {
    isInternal = true;
    targetUrl = internalMatch.url;
    internalPath = internalMatch.pathname;
  } else {
    // Reject own-host non-allowlisted paths explicitly so nothing can bounce to /api/admin/* etc.
    try {
      const parsed = new URL(rawTarget);
      if (isOwnHost(parsed.hostname)) {
        res.status(400).json({ ok: false, code: "DISALLOWED_PATH", error: "Unsupported download path." });
        return;
      }
    } catch {
      res.status(400).json({ ok: false, code: "INVALID_TARGET", error: "Invalid target URL." });
      return;
    }
    if (!(await isSafeExternalUrlResolved(rawTarget))) {
      res.status(400).json({ ok: false, code: "UNSAFE_TARGET", error: "Blocked target URL." });
      return;
    }
    targetUrl = rawTarget;
  }

  let effectiveKind: "mp4" | "hls" = requestedKind;
  if (isInternal && internalPath.endsWith("/hls-proxy")) {
    effectiveKind = "hls";
  } else if (isInternal && (internalPath.startsWith("/api/tg-media/stream/") || internalPath.endsWith("/download-mp4") || internalPath.endsWith("/video-proxy"))) {
    effectiveKind = "mp4";
  }

  let cachedManifest: TicketEntry["cachedManifest"];

  // Fast server-side pre-verification so dead/expired links fail cleanly
  // BEFORE launching 1DM or ADM.
  if (effectiveKind === "mp4" && wantPrepare && isInternal && internalPath.endsWith("/download-mp4")) {
    const port = getInternalPort();
    const prepUrl = new URL(targetUrl);
    prepUrl.searchParams.set("prepare", "1");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 55_000);
    try {
      const r = await fetch(`http://127.0.0.1:${port}${prepUrl.pathname}${prepUrl.search}`, {
        method: "GET",
        headers: { "x-internal": "1" },
        signal: ctrl.signal,
      });
      if (r.status === 503) {
        res.status(503).json({ ok: false, code: "SERVER_BUSY" });
        return;
      }
      if (!r.ok) {
        res.status(502).json({ ok: false, code: "PREPARE_FAILED", status: r.status });
        return;
      }
      const data = (await r.json().catch(() => null)) as { ok?: boolean; ready?: boolean } | null;
      if (!data?.ok || !data?.ready) {
        res.status(502).json({ ok: false, code: "PREPARE_NOT_READY" });
        return;
      }
    } catch {
      res.status(504).json({ ok: false, code: "PREPARE_TIMEOUT" });
      return;
    } finally {
      clearTimeout(timer);
    }
  } else if (effectiveKind === "hls") {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const r = await fetchTicketTarget({ isInternal, targetUrl, ref, ua }, { method: "GET", signal: ctrl.signal });
      // Handle internal hls-proxy -> tg-media/stream redirect cleanly
      if (isInternal && (r.status === 301 || r.status === 302 || r.status === 307 || r.status === 308)) {
        const loc = r.headers.get("location") || "";
        const redir = normalizeInternalUrl(loc);
        try { await r.body?.cancel(); } catch {}
        if (!redir) {
          res.status(502).json({ ok: false, code: "UPSTREAM_UNAVAILABLE", status: r.status });
          return;
        }
        targetUrl = redir.url;
        internalPath = redir.pathname;
        effectiveKind = "mp4";
      } else {
        if (!r.ok) {
          const codeStatus = r.status === 404 || r.status === 410 ? 404 : 502;
          try { await r.body?.cancel(); } catch {}
          res.status(codeStatus).json({ ok: false, code: "UPSTREAM_UNAVAILABLE", status: r.status });
          return;
        }
        const text = (await r.text()).slice(0, MAX_MANIFEST_BYTES);
        if (!text.includes("#EXTM3U")) {
          res.status(502).json({ ok: false, code: "INVALID_MANIFEST" });
          return;
        }
        cachedManifest = {
          body: text,
          finalUrl: isInternal ? targetUrl : (r.url || targetUrl),
          exp: Date.now() + MANIFEST_CACHE_TTL_MS,
        };
      }
    } catch {
      res.status(502).json({ ok: false, code: "UPSTREAM_TIMEOUT" });
      return;
    } finally {
      clearTimeout(timer);
    }
  } else {
    // Quick MP4 Range probe
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const r = await fetchTicketTarget(
        { isInternal, targetUrl, ref, ua },
        { method: "GET", headers: { Range: "bytes=0-1023" }, signal: ctrl.signal },
      );
      const ct = String(r.headers.get("content-type") || "").toLowerCase();
      try { await r.body?.cancel(); } catch {}
      const ok =
        (r.status === 200 || r.status === 206) &&
        !ct.includes("text/html") &&
        !ct.includes("application/json");
      if (!ok) {
        const codeStatus = r.status === 404 || r.status === 410 ? 404 : 502;
        res.status(codeStatus).json({ ok: false, code: "UPSTREAM_UNAVAILABLE", status: r.status });
        return;
      }
    } catch {
      res.status(502).json({ ok: false, code: "UPSTREAM_TIMEOUT" });
      return;
    } finally {
      clearTimeout(timer);
    }
  }

  // Enforce clean bounds
  if (rootCount >= MAX_ROOT_TICKETS) {
    pruneTickets();
  }

  const displayName = sanitizeDisplayFilename(body.filename, effectiveKind);
  const urlFileName = buildUrlFileName(body.filename, effectiveKind);
  const id = mintId();
  const now = Date.now();
  const entry: TicketEntry = {
    id,
    parentId: id,
    isInternal,
    targetUrl,
    kind: effectiveKind,
    filename: displayName,
    ref,
    ua,
    exp: now + TICKET_TTL_MS,
    createdAt: now,
    cachedManifest,
    childMap: effectiveKind === "hls" ? new Map() : undefined,
  };
  tickets.set(id, entry);
  rootCount++;

  res.status(200).json({
    ok: true,
    id,
    kind: effectiveKind,
    url: `${getPublicOrigin()}/d/${id}/${urlFileName}`,
    expiresInSec: Math.floor(TICKET_TTL_MS / 1000),
  });
});

// ── HEAD / GET /d/:id/:file — serve opaque ticket without leaking API or upstream URLs ──
async function handleServeTicket(req: Request, res: Response, headOnly: boolean): Promise<void> {
  const id = String(req.params.id || "").trim();
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range, If-Range, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range, Content-Type, Content-Disposition");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");

  if (!TICKET_ID_RE.test(id)) {
    res.status(404).end();
    return;
  }

  const entry = tickets.get(id);
  const now = Date.now();
  if (!entry || entry.exp <= now) {
    if (entry) {
      tickets.delete(id);
      if (entry.parentId === entry.id && rootCount > 0) rootCount--;
    }
    res.status(404).end();
    return;
  }

  const root = entry.parentId === entry.id ? entry : tickets.get(entry.parentId);
  if (!root || root.exp <= now) {
    tickets.delete(id);
    res.status(404).end();
    return;
  }

  // HLS playlist ticket
  if (entry.kind === "hls") {
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (headOnly) {
      res.status(200).end();
      return;
    }

    let manifestBody = "";
    let manifestBaseUrl = entry.targetUrl;

    if (entry.cachedManifest && entry.cachedManifest.exp > now) {
      manifestBody = entry.cachedManifest.body;
      manifestBaseUrl = entry.cachedManifest.finalUrl;
    } else {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15_000);
      try {
        const r = await fetchTicketTarget(entry, { method: "GET", signal: ctrl.signal });
        if (!r.ok) {
          try { await r.body?.cancel(); } catch {}
          res.status(r.status === 404 || r.status === 410 ? 404 : 502).end();
          return;
        }
        manifestBody = (await r.text()).slice(0, MAX_MANIFEST_BYTES);
        manifestBaseUrl = entry.isInternal ? entry.targetUrl : (r.url || entry.targetUrl);
        if (!manifestBody.includes("#EXTM3U")) {
          res.status(502).end();
          return;
        }
        entry.cachedManifest = {
          body: manifestBody,
          finalUrl: manifestBaseUrl,
          exp: now + MANIFEST_CACHE_TTL_MS,
        };
      } catch {
        res.status(502).end();
        return;
      } finally {
        clearTimeout(timer);
      }
    }

    const rewritten = rewriteManifestToOpaque(manifestBody, manifestBaseUrl, root);
    const buf = Buffer.from(rewritten, "utf8");
    res.setHeader("Content-Length", String(buf.byteLength));
    res.status(200).end(buf);
    return;
  }

  // MP4 or HLS segment/key ticket
  const ctrl = new AbortController();
  const connectTimer = setTimeout(() => ctrl.abort(), 20_000);
  const forwardHeaders: Record<string, string> = {};
  if (typeof req.headers.range === "string" && req.headers.range.trim()) {
    forwardHeaders["Range"] = req.headers.range.trim();
  }
  if (typeof req.headers["if-range"] === "string" && req.headers["if-range"].trim()) {
    forwardHeaders["If-Range"] = req.headers["if-range"].trim();
  }

  const onClientClose = () => {
    if (!res.writableEnded) {
      try { ctrl.abort(); } catch {}
    }
  };
  res.once("close", onClientClose);

  try {
    let upstream = await fetchTicketTarget(entry, {
      method: headOnly ? "HEAD" : "GET",
      headers: forwardHeaders,
      signal: ctrl.signal,
    });
    // Graceful fallback if upstream refuses HEAD
    let headFallbackUsed = false;
    if (headOnly && (upstream.status === 405 || upstream.status === 403 || upstream.status === 400)) {
      try { await upstream.body?.cancel(); } catch {}
      headFallbackUsed = true;
      upstream = await fetchTicketTarget(entry, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        signal: ctrl.signal,
      });
    }
    clearTimeout(connectTimer);

    if (upstream.status === 404 || upstream.status === 410) {
      try { await upstream.body?.cancel(); } catch {}
      res.status(404).end();
      return;
    }

    const fallbackCt = entry.kind === "mp4" ? "video/mp4" : "video/MP2T";
    res.setHeader("Content-Type", upstream.headers.get("content-type") || fallbackCt);
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    let responseStatus = upstream.status;
    if (headFallbackUsed) {
      const cr = upstream.headers.get("content-range") || "";
      const slashIdx = cr.lastIndexOf("/");
      const totalStr = slashIdx >= 0 ? cr.slice(slashIdx + 1).trim() : "";
      const totalMatch = new RegExp("^\\d+$").test(totalStr) ? [cr, totalStr] : null;
      if (totalMatch) {
        res.setHeader("Content-Length", totalMatch[1]);
      } else {
        const cl = upstream.headers.get("content-length");
        if (cl && upstream.status === 200) res.setHeader("Content-Length", cl);
      }
      const etag = upstream.headers.get("etag");
      if (etag) res.setHeader("ETag", etag);
      responseStatus = 200;
    } else {
      for (const [src, dst] of [
        ["content-length", "Content-Length"],
        ["content-range", "Content-Range"],
        ["etag", "ETag"],
      ] as const) {
        const val = upstream.headers.get(src);
        if (val) res.setHeader(dst, val);
      }
    }
    if (entry.kind === "mp4") {
      res.setHeader("Content-Disposition", formatSafeAttachmentDisposition(entry.filename));
      res.setHeader("Cache-Control", "private, max-age=600");
    } else {
      res.setHeader("Cache-Control", "public, max-age=60");
    }

    res.status(responseStatus);
    if (headOnly) {
      try { await upstream.body?.cancel(); } catch {}
      res.end();
      return;
    }
    await pipeNodeBody(upstream.body, res, ctrl);
  } catch {
    clearTimeout(connectTimer);
    if (!res.headersSent) {
      res.status(502).end();
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    res.off("close", onClientClose);
  }
}

router.head("/d/:id/:file", (req, res) => { void handleServeTicket(req, res, true); });
router.get("/d/:id/:file", (req, res) => { void handleServeTicket(req, res, false); });

export default router;
