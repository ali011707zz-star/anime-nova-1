import { Router, type Request, type Response } from "express";
import {
  issueAnonToken,
  issueDownloadToken,
  checkRateLimit,
  validateMobileAppIdentity,
  isOutdatedMobileUserAgent,
  MOBILE_CLIENT_ID,
  DEFAULT_MIN_MOBILE_VERSION,
} from "../lib/security.js";

const router = Router();

function rejectBlockedMobileTokenRequest(req: Request, res: Response): boolean {
  const hasClientHeader = req.headers["x-nova-client"] !== undefined;
  const outdatedUa = isOutdatedMobileUserAgent(req.headers["user-agent"]);
  if (!hasClientHeader && !outdatedUa) return false;

  if (outdatedUa && !hasClientHeader) {
    res.status(403).json({
      error: "هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً. حمّل النسخة الرسمية من animenovaa.duckdns.org/app",
      code: "APP_UPDATE_REQUIRED",
      officialDownloadRequired: true,
      minVersion: DEFAULT_MIN_MOBILE_VERSION,
      apkUrl: "https://animenovaa.duckdns.org/nova.apk?v=1.0.10",
      officialUrl: "https://animenovaa.duckdns.org/app",
    });
    return true;
  }

  const identity = validateMobileAppIdentity(req.headers);
  if (!identity.ok) {
    res.status(403).json({
      error:
        identity.code === "APK_TAMPERED"
          ? "تم اكتشاف تعديل غير مصرح به على التطبيق. حمّل النسخة الرسمية من animenovaa.duckdns.org/app"
          : "هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً. حمّل النسخة الرسمية من animenovaa.duckdns.org/app",
      code: identity.code,
      officialDownloadRequired: true,
      minVersion: DEFAULT_MIN_MOBILE_VERSION,
      apkUrl: "https://animenovaa.duckdns.org/nova.apk?v=1.0.10",
      officialUrl: "https://animenovaa.duckdns.org/app",
    });
    return true;
  }
  return false;
}

function mobileDownloadLease(req: Request) {
  const clientId = Array.isArray(req.headers["x-nova-client"])
    ? req.headers["x-nova-client"][0]
    : req.headers["x-nova-client"];
  return clientId === MOBILE_CLIENT_ID && validateMobileAppIdentity(req.headers).ok
    ? issueDownloadToken()
    : null;
}

function tokenResponse(req: Request) {
  const { token, exp } = issueAnonToken();
  const download = mobileDownloadLease(req);
  return {
    token,
    exp,
    ttl: 300,
    ...(download ? { downloadToken: download.token, downloadExp: download.exp } : {}),
  };
}

// POST /api/auth/anon-token — يصدر توكن قصير العمر (5 دقائق)
router.post("/api/auth/anon-token", (req, res) => {
  const ip =
    (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown";
  if (!checkRateLimit(`tok:${ip}`, 120, 60_000)) {
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  if (rejectBlockedMobileTokenRequest(req, res)) return;
  res.json(tokenResponse(req));
});

// GET fallback
router.get("/api/auth/anon-token", (req, res) => {
  const ip =
    (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown";
  if (!checkRateLimit(`tok:${ip}`, 120, 60_000)) {
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  if (rejectBlockedMobileTokenRequest(req, res)) return;
  res.json(tokenResponse(req));
});

export default router;
