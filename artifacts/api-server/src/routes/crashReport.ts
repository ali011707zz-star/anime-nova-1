/**
 * crashReport.ts — استقبال أعطال Nova Mobile وحفظها في السيرفر
 * GET  /api/crash-report         → آخر 200 خطأ (للمطور فقط)
 * POST /api/crash-report         → إضافة خطأ جديد من الموبايل
 * DELETE /api/crash-report        → مسح كل السجلات
 */
import { Router } from "express";
import { logger } from "../lib/logger.js";
import { sendAdminAlert } from "./telegram.js";
import { checkAppSecret, checkRateLimit, getClientIp } from "../lib/security.js";
import { isWebAdmin } from "./webAdmin.js";

function sanitizeAlertText(val: unknown, maxLen: number): string {
  return String(val ?? "")
    .replace(/[`*_\[\]()~>#+=|{}.!-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

const router = Router();

interface CrashEntry {
  ts: number;
  app?: string;
  type: string;
  message: string;
  stack?: string;
  context?: string;
  isFatal?: boolean;
  platform?: string;
  version?: string | number;
  appVersion?: string;
  deviceModel?: string;
  otaUpdateId?: string;
}

// حد أقصى 500 خطأ في الذاكرة
const MAX = 500;
const crashLog: CrashEntry[] = [];
/* Sampled playback telemetry (type:"telemetry", 1% of sessions, capped
   client-side) lives apart from crashes: separate ring, info-level log,
   never a Telegram alert, read via GET ?type=telemetry. */
const telemetryLog: CrashEntry[] = [];

/* POST /api/crash-report — استقبال خطأ جديد */
router.post("/", (req, res) => {
  try {
    const ip = getClientIp(req);
    if (!checkRateLimit(`crash-post:${ip}`, 20, 5 * 60_000)) {
      res.status(429).json({ ok: false, error: "Too many crash reports" });
      return;
    }

    const entry = req.body as CrashEntry;
    if (!entry?.message || typeof entry.message !== "string") {
      res.status(400).json({ ok: false });
      return;
    }

    const bounded: CrashEntry = {
      ts: Date.now(),
      app: entry.app === "anime-nova" || entry.app === "nova-film" ? entry.app : undefined,
      type: String(entry.type || "error").slice(0, 80),
      message: entry.message.slice(0, 1000),
      stack: typeof entry.stack === "string" ? entry.stack.slice(0, 2000) : undefined,
      context: typeof entry.context === "string" ? entry.context.slice(0, 300) : undefined,
      isFatal: Boolean(entry.isFatal),
      platform: typeof entry.platform === "string" ? entry.platform.slice(0, 32) : undefined,
      version: entry.version !== undefined ? String(entry.version).slice(0, 32) : undefined,
      appVersion: typeof entry.appVersion === "string" ? entry.appVersion.slice(0, 32) : undefined,
      deviceModel: typeof entry.deviceModel === "string" ? entry.deviceModel.slice(0, 80) : undefined,
      otaUpdateId: typeof entry.otaUpdateId === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(entry.otaUpdateId)
        ? entry.otaUpdateId : undefined,
    };

    const isTelemetry = bounded.type === "telemetry" && !bounded.isFatal;
    if (isTelemetry) {
      telemetryLog.unshift(bounded);
      if (telemetryLog.length > MAX) telemetryLog.splice(MAX);
      const cleanTel = (v: unknown, n: number) => String(v ?? "?").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, n);
      logger.info(
        `[playback-telemetry] [app=${cleanTel(bounded.app, 20)}] [v=${cleanTel(bounded.appVersion, 32)}] ` +
        `[ota=${bounded.otaUpdateId ? bounded.otaUpdateId.slice(0, 8) : "embedded/none"}] ` +
        `[device=${cleanTel(bounded.deviceModel, 80)}] ${cleanTel(bounded.message, 160)}`
      );
      res.json({ ok: true });
      return;
    }
    crashLog.unshift(bounded);
    if (crashLog.length > MAX) crashLog.splice(MAX);

    // طباعة في سجلات السيرفر للرؤية الفورية
    const prefix = bounded.isFatal ? "🔴 FATAL" : "🟡";
    const clean = (v: unknown, n: number) => String(v ?? "?").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, n);
    logger.warn(
      `[crash-report] ${prefix} [app=${clean(bounded.app, 20)}] [v=${clean(bounded.appVersion, 32)}] ` +
      `[ota=${bounded.otaUpdateId ? bounded.otaUpdateId.slice(0, 8) : "embedded/none"}] ` +
      `[device=${clean(bounded.deviceModel, 80)}] [${clean(bounded.platform, 32)}/${clean(bounded.version, 32)}] ` +
      `[${bounded.type}] [ctx=${clean(bounded.context, 120)}] ${bounded.message.slice(0, 200)}`
    );

    // تنبيه Telegram فوري عند الأعطال القاتلة (محدود المعدل ومنقى من حقن Markdown)
    if (bounded.isFatal && checkRateLimit("crash-tg-global", 5, 10 * 60_000)) {
      const device = sanitizeAlertText(
        [bounded.deviceModel, bounded.platform, bounded.version].filter(Boolean).join(" / "),
        100,
      );
      const appVer = bounded.appVersion ? ` v${sanitizeAlertText(bounded.appVersion, 24)}` : "";
      const otaTag = bounded.otaUpdateId ? ` OTA ${bounded.otaUpdateId.slice(0, 8)}` : "";
      sendAdminAlert(
        `🔴 Nova Mobile FATAL CRASH${appVer}${otaTag}\n` +
        `📱 ${device || "unknown device"}\n` +
        `📌 [${sanitizeAlertText(bounded.type, 60)}] ${sanitizeAlertText(bounded.message, 300)}\n` +
        (bounded.context ? `🔗 ${sanitizeAlertText(bounded.context, 120)}\n` : "") +
        (bounded.stack ? sanitizeAlertText(bounded.stack, 350) : "")
      ).catch(() => {});
    }

    res.json({ ok: true });
  } catch {
    res.status(500).json({ ok: false });
  }
});

/* GET /api/crash-report — عرض السجلات (للمدير فقط) */
router.get("/", (req, res) => {
  const secret = req.headers["x-admin-secret"] as string | undefined;
  if (!isWebAdmin(req) && !checkAppSecret(secret)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (req.query.type === "telemetry") {
    res.json({ count: telemetryLog.length, entries: telemetryLog.slice(0, 200) });
    return;
  }
  res.json({ count: crashLog.length, entries: crashLog.slice(0, 200) });
});

/* DELETE /api/crash-report — مسح (للمدير فقط) */
router.delete("/", (req, res) => {
  const secret = req.headers["x-admin-secret"] as string | undefined;
  if (!isWebAdmin(req) && !checkAppSecret(secret)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  crashLog.splice(0);
  res.json({ ok: true });
});

export default router;
