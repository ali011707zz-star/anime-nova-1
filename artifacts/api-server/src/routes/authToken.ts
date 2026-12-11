import { Router, type Request, type Response } from "express";
import {
  issueAnonToken,
  issueDownloadToken,
  checkRateLimit,
  getClientIp,
  validateMobileAppIdentity,
  isOutdatedMobileUserAgent,
  MOBILE_CLIENT_ID,
  NOVA_FILM_CLIENT_ID,
  DEFAULT_MIN_MOBILE_VERSION,
  DEFAULT_MIN_NOVA_FILM_VERSION,
  LATEST_NOVA_FILM_VERSION,
  noteAuthenticatedClientIp,
} from "../lib/security.js";

const router = Router();

function isNovaFilmRequest(req: Request): boolean {
  const rawClient = req.headers["x-nova-client"];
  const clientId = Array.isArray(rawClient) ? rawClient[0] : rawClient;
  if (clientId === NOVA_FILM_CLIENT_ID) return true;
  const rawUa = req.headers["user-agent"];
  const ua = Array.isArray(rawUa) ? rawUa[0] : rawUa;
  return /\bNovaFilm\//i.test(String(ua || ""));
}

function rejectBlockedMobileTokenRequest(req: Request, res: Response): boolean {
  const hasClientHeader = req.headers["x-nova-client"] !== undefined;
  const outdatedUa = isOutdatedMobileUserAgent(req.headers["user-agent"]);
  if (!hasClientHeader && !outdatedUa) return false;
  const isFilm = isNovaFilmRequest(req);
  const minFilmVer = process.env.NOVA_FILM_MIN_VERSION?.trim() || DEFAULT_MIN_NOVA_FILM_VERSION;
  const latestFilmVer = process.env.NOVA_FILM_LATEST_VERSION?.trim() || LATEST_NOVA_FILM_VERSION;

  if (outdatedUa && !hasClientHeader) {
    res.status(403).json({
      error: isFilm
        ? `هذه النسخة من NOVA FILM قديمة وتم إيقافها. يرجى التحديث إلى الإصدار v${latestFilmVer}.`
        : "هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً. حمّل النسخة الرسمية من anime-nova.top/app",
      code: "APP_UPDATE_REQUIRED",
      officialDownloadRequired: true,
      minVersion: isFilm ? minFilmVer : DEFAULT_MIN_MOBILE_VERSION,
      ...(isFilm ? { latestVersion: latestFilmVer } : {}),
      apkUrl: "https://anime-nova.top/nova.apk?v=1.0.12",
      officialUrl: "https://anime-nova.top/app",
    });
    return true;
  }

  const identity = validateMobileAppIdentity(req.headers);
  if (!identity.ok) {
    res.status(403).json({
      error: isFilm
        ? `هذه النسخة من NOVA FILM قديمة أو غير صالحة (${identity.code}). يرجى التحديث إلى الإصدار v${latestFilmVer}.`
        : identity.code === "APK_TAMPERED"
          ? "تم اكتشاف تعديل غير مصرح به على التطبيق. حمّل النسخة الرسمية من anime-nova.top/app"
          : "هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً. حمّل النسخة الرسمية من anime-nova.top/app",
      code: identity.code,
      officialDownloadRequired: true,
      minVersion: isFilm ? minFilmVer : DEFAULT_MIN_MOBILE_VERSION,
      ...(isFilm ? { latestVersion: latestFilmVer } : {}),
      apkUrl: "https://anime-nova.top/nova.apk?v=1.0.12",
      officialUrl: "https://anime-nova.top/app",
    });
    return true;
  }
  return false;
}

function mobileDownloadLease(req: Request) {
  const clientId = Array.isArray(req.headers["x-nova-client"])
    ? req.headers["x-nova-client"][0]
    : req.headers["x-nova-client"];
  return (clientId === MOBILE_CLIENT_ID || clientId === NOVA_FILM_CLIENT_ID) &&
    validateMobileAppIdentity(req.headers).ok
    ? issueDownloadToken(isNovaFilmRequest(req) ? "film" : "anime")
    : null;
}

function tokenResponse(req: Request) {
  const { token, exp } = issueAnonToken(isNovaFilmRequest(req) ? "film" : "anime");
  noteAuthenticatedClientIp(getClientIp(req));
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
  const ip = getClientIp(req);
  if (!checkRateLimit(`tok:${ip}`, 120, 60_000)) {
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  if (rejectBlockedMobileTokenRequest(req, res)) return;
  res.json(tokenResponse(req));
});

// GET fallback
router.get("/api/auth/anon-token", (req, res) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`tok:${ip}`, 120, 60_000)) {
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  if (rejectBlockedMobileTokenRequest(req, res)) return;
  res.json(tokenResponse(req));
});

export default router;
