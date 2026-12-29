import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { checkAppSecret, validateDownloadToken, isDirectLoopbackRequest } from "../lib/security.js";
import { getEmailUser } from "../auth/emailAuth.js";
import { isWebAdmin } from "./webAdmin.js";
import {
  parseHttpByteRange,
  verifyTgStreamToken,
} from "../lib/telegramStorageLogic.mjs";
import {
  getTelegramEpisodeById,
  getTelegramSeriesById,
  getStreamSigningSecret,
  getEpisodeFileSizeFallback,
  streamTelegramEpisodeRange,
  getSubtitleVttForEpisode,
  downloadTelegramSmallFile,
  listTelegramMediaAdmin,
  softDeleteTelegramEpisode,
  softDeleteTelegramChapter,
  getTelegramChapterPageBuffer,
  autoFillMissingPostersBatch,
} from "../lib/telegramStorage.js";

const router = Router();

async function hasAdminAccess(req: Request): Promise<boolean> {
  const provided = req.headers["x-relay-secret"] as string | undefined;
  if (checkAppSecret(provided)) return true;
  if (isWebAdmin(req)) return true;
  const eu = await getEmailUser(req);
  return eu?.plan === "admin";
}

function checkSignedAccess(epId: number, req: Request): boolean {
  const exp = String(req.query.exp || "");
  const sig = String(req.query.sig || "");
  const secret = getStreamSigningSecret();
  return verifyTgStreamToken(epId, exp, sig, secret);
}

/* ── HEAD / GET /api/tg-media/stream/:epId ────────────────────────────── */
async function handleStream(req: Request, res: Response, headOnly: boolean) {
  const epId = Number.parseInt(String(req.params.epId || "0"), 10);
  if (!Number.isFinite(epId) || epId <= 0) {
    res.status(400).json({ error: "invalid episode id" });
    return;
  }
  if (!checkSignedAccess(epId, req)) {
    res.status(401).json({ error: "invalid or expired stream signature" });
    return;
  }
  // Attachment download requires a download token on top of the signed
  // stream URL, so a leaked/shared playback link cannot be turned into a
  // bulk download. The mobile download manager sends X-Download-Token.
  if (String(req.query.dl || "") === "1" && !isDirectLoopbackRequest(req)) {
    const dlH = req.headers["x-download-token"];
    const dlTok = (Array.isArray(dlH) ? dlH[0] : dlH) || String(req.query.dlToken || req.query.downloadToken || "");
    if (!validateDownloadToken(dlTok, "anime")) {
      res.status(403).json({ error: "download token required", code: "INVALID_TOKEN" });
      return;
    }
  }

  try {
    const ep = await getTelegramEpisodeById(epId);
    if (!ep) {
      res.status(404).json({ error: "episode not found" });
      return;
    }

    const totalSize = await getEpisodeFileSizeFallback(ep);
    if (!totalSize || totalSize <= 0) {
      res.status(502).json({ error: "unable to determine file size" });
      return;
    }

    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
    const range = parseHttpByteRange(rangeHeader, totalSize);
    if (!range) {
      res.setHeader("Content-Range", `bytes */${totalSize}`);
      res.status(416).end();
      return;
    }

    const mime = ep.mime_type && ep.mime_type.startsWith("video/") ? ep.mime_type : "video/mp4";
    res.setHeader("Content-Type", mime);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Length", String(range.chunkLength));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition");
    if (String(req.query.dl || "") === "1") {
      const rawName = String(req.query.filename || "").trim().replace(/[\\/:*?"<>|\r\n]+/g, "_").replace(/\s+/g, " ").slice(0, 120);
      const baseName = rawName || `nova-episode-${epId}.mp4`;
      const finalName = /\.mp4$/i.test(baseName) ? baseName : `${baseName}.mp4`;
      const asciiName = finalName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "") || `nova-episode-${epId}.mp4`;
      res.setHeader("Content-Disposition", `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(finalName)}`);
    }

    if (range.isPartial) {
      res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${totalSize}`);
      res.status(206);
    } else {
      res.status(200);
    }

    if (headOnly) {
      res.end();
      return;
    }

    await streamTelegramEpisodeRange(ep, range, req, res);
  } catch (err: any) {
    console.error("[tg-stream] error:", err?.message || err);
    if (!res.headersSent) {
      res.status(502).json({ error: "stream failed" });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

router.head("/api/tg-media/stream/:epId", (req, res) => { void handleStream(req, res, true); });
router.get("/api/tg-media/stream/:epId", (req, res) => { void handleStream(req, res, false); });

/* ── GET /api/tg-media/subtitle/:epId ─────────────────────────────────── */
router.get("/api/tg-media/subtitle/:epId", async (req: Request, res: Response) => {
  const epId = Number.parseInt(String(req.params.epId || "0"), 10);
  if (!Number.isFinite(epId) || epId <= 0 || !checkSignedAccess(epId, req)) {
    res.status(401).end();
    return;
  }
  try {
    const ep = await getTelegramEpisodeById(epId);
    if (!ep) { res.status(404).end(); return; }
    const vtt = await getSubtitleVttForEpisode(ep);
    if (!vtt) { res.status(404).end(); return; }
    res.setHeader("Content-Type", "text/vtt; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.send(vtt);
  } catch {
    res.status(502).end();
  }
});

/* ── GET /api/tg-media/poster/:seriesId ───────────────────────────────── */
const _posterCache = new Map<number, { buf: Buffer; mime: string; ts: number; etag: string }>();
const POSTER_CACHE_MAX_ENTRIES = 256;
const POSTER_CACHE_MAX_BYTES = 48 * 1024 * 1024;
let posterCacheBytes = 0;

function posterCachePut(seriesId: number, buf: Buffer, mime: string): string {
  const etag = `"${createHash("sha256").update(buf).digest("hex").slice(0, 32)}"`;
  if (buf.length > 4 * 1024 * 1024) return etag;
  const existing = _posterCache.get(seriesId);
  if (existing) posterCacheBytes -= existing.buf.length;
  _posterCache.set(seriesId, { buf, mime, ts: Date.now(), etag });
  posterCacheBytes += buf.length;
  while (_posterCache.size > POSTER_CACHE_MAX_ENTRIES || posterCacheBytes > POSTER_CACHE_MAX_BYTES) {
    const oldest = _posterCache.keys().next().value;
    if (oldest === undefined || oldest === seriesId) break;
    const entry = _posterCache.get(oldest);
    if (entry) posterCacheBytes -= entry.buf.length;
    _posterCache.delete(oldest);
  }
  return etag;
}

export function invalidateTelegramPosterCache(seriesId: number): void {
  const existing = _posterCache.get(seriesId);
  if (existing) posterCacheBytes -= existing.buf.length;
  _posterCache.delete(seriesId);
}

router.get("/api/tg-media/poster/:seriesId", async (req: Request, res: Response) => {
  const seriesId = Number.parseInt(String(req.params.seriesId || "0"), 10);
  if (!Number.isFinite(seriesId) || seriesId <= 0) { res.status(400).end(); return; }
  try {
    const cached = _posterCache.get(seriesId);
    if (cached && Date.now() - cached.ts < 6 * 3600 * 1000) {
      res.setHeader("Content-Type", cached.mime);
      res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
      res.setHeader("ETag", cached.etag);
      if (req.headers["if-none-match"] === cached.etag) {
        res.status(304).end();
        return;
      }
      res.send(cached.buf);
      return;
    }
    const series = await getTelegramSeriesById(seriesId);
    if (!series) { res.status(404).end(); return; }
    if (series.poster_file_id) {
      const dl = await downloadTelegramSmallFile(series.poster_file_id);
      if (dl) {
        const mime = /\.png$/i.test(dl.filePath) ? "image/png" : /\.webp$/i.test(dl.filePath) ? "image/webp" : "image/jpeg";
        const etag = posterCachePut(seriesId, dl.buffer, mime);
        res.setHeader("Content-Type", mime);
        res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
        res.setHeader("ETag", etag);
        res.send(dl.buffer);
        return;
      }
    }
    if (series.poster_url) {
      res.redirect(302, series.poster_url);
      return;
    }
    res.status(404).end();
  } catch {
    res.status(502).end();
  }
});

/* ── Admin Management Routes ──────────────────────────────────────────── */
router.get("/api/tg-media/admin/list", async (req: Request, res: Response) => {
  if (!(await hasAdminAccess(req))) { res.status(401).json({ ok: false, error: "unauthorized" }); return; }
  try {
    const data = await listTelegramMediaAdmin();
    res.json({ ok: true, ...data });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "failed" });
  }
});

router.post("/api/tg-media/admin/autofill-posters", async (req: Request, res: Response) => {
  if (!(await hasAdminAccess(req))) { res.status(401).json({ ok: false, error: "unauthorized" }); return; }
  try {
    const limit = Math.max(1, Math.min(50, Number.parseInt(String(req.query.limit || "20"), 10) || 20));
    const batch = await autoFillMissingPostersBatch(limit);
    _posterCache.clear();
    posterCacheBytes = 0;
    res.json({
      ok: true,
      updated: batch.updated,
      totalMissing: batch.totalMissing,
      updatedTitles: batch.updatedTitles,
      stillMissing: batch.stillMissing.map((s) => ({ id: s.id, section: s.section, title: s.title })),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "failed" });
  }
});

/* ── GET /api/tg-media/manga-page/:chapterId/:pageIndex ───────────────── */
router.get("/api/tg-media/manga-page/:chapterId/:pageIndex", async (req: Request, res: Response) => {
  const chapterId = Number.parseInt(String(req.params.chapterId || "0"), 10);
  const pageIndex = Number.parseInt(String(req.params.pageIndex || "0"), 10);
  if (!Number.isFinite(chapterId) || chapterId <= 0 || !Number.isFinite(pageIndex) || pageIndex <= 0) {
    res.status(400).end();
    return;
  }
  try {
    const page = await getTelegramChapterPageBuffer(chapterId, pageIndex);
    if (!page) { res.status(404).end(); return; }
    res.setHeader("Content-Type", page.mime);
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.send(page.buffer);
  } catch (err: any) {
    console.error("[tg-manga-page] error:", err?.message || err);
    res.status(502).end();
  }
});

router.delete("/api/tg-media/admin/episode/:epId", async (req: Request, res: Response) => {
  if (!(await hasAdminAccess(req))) { res.status(401).json({ ok: false, error: "unauthorized" }); return; }
  const epId = Number.parseInt(String(req.params.epId || "0"), 10);
  if (!Number.isFinite(epId) || epId <= 0) { res.status(400).json({ ok: false, error: "invalid id" }); return; }
  const deleted = await softDeleteTelegramEpisode(epId);
  res.json({ ok: deleted });
});

router.delete("/api/tg-media/admin/chapter/:chId", async (req: Request, res: Response) => {
  if (!(await hasAdminAccess(req))) { res.status(401).json({ ok: false, error: "unauthorized" }); return; }
  const chId = Number.parseInt(String(req.params.chId || "0"), 10);
  if (!Number.isFinite(chId) || chId <= 0) { res.status(400).json({ ok: false, error: "invalid id" }); return; }
  const deleted = await softDeleteTelegramChapter(chId);
  res.json({ ok: deleted });
});

export default router;
