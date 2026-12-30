import fs from "fs";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import path from "path";
import http from "http";
import { fileURLToPath } from "url";
import pinoHttp from "pino-http";
import router from "./routes";
import userdataRouter from "./routes/userdata.js";
import customListsRouter from "./routes/customLists.js";
import publicProfileRouter from "./routes/publicProfile.js";
import leaderboardRouter from "./routes/leaderboard.js";
import commentsRouter from "./routes/comments.js";
import adminRouter from "./routes/admin.js";
import dbRelayRouter from "./routes/dbRelay.js";
import reportRouter from "./routes/report.js";
import telegramRouter, { sendAdminAlert } from "./routes/telegram.js";
import telegramStorageRouter from "./routes/telegramStorage.js";
import authTokenRouter from "./routes/authToken.js";
import pushRouter from "./routes/push.js";
import newsRouter from "./routes/news.js";
import notificationsRouter from "./routes/notifications.js";
import { logger } from "./lib/logger";
import { sbSelect } from "./lib/supabaseClient.js";
import { setupSession, registerEmailAuthRoutes, registerGoogleAuthRoutes, registerGithubAuthRoutes } from "./auth/index.js";
import sitemapRouter, { getCachedTrendingAnimeMeta } from "./routes/sitemap.js";
import {
  APP_VERSION,
  FILM_DOWNLOADER_CODE,
  FILM_FAQ_ITEMS,
  FILM_OG_IMAGE,
  FILM_VERSION,
  OFFICIAL_FAQ_ITEMS,
  SEO_DEFAULTS,
  SITE_BASE,
  buildCanonicalUrl,
  buildHreflangTags,
  buildPageJsonLd,
  classifySpaRoute,
  getCategorySeoPage,
  needsTrailingSlashRedirect,
} from "./lib/seoLogic.mjs";
import { buildAndroidAssetLinks } from "./lib/telegramLinksLogic.mjs";
import { getAnimeSeoEntryById, getArabicAnimeTitleById } from "./lib/arabicAnimeTitles.js";
import crashReportRouter from "./routes/crashReport.js";
import hlsProxyRouter from "./routes/hlsProxy.js";
import dlTicketRouter from "./routes/dlTicket.js";
import otaRouter from "./routes/ota.js";
import avatarsRouter from "./routes/avatars.js";
import filmRouter from "./routes/film.js";
import otaFilmRouter from "./routes/otaFilm.js";
import mediaVaultRouter from "./routes/mediaVault.js";
import { registerWebAdminRoutes } from "./routes/webAdmin.js";
import analyticsRouter from "./routes/analytics.js";
import deviceLinkRouter from "./routes/deviceLink.js";
import {
  validateAnonToken,
  validateMobileAppIdentity,
  checkRateLimit,
  assertSecurityConfig,
  getClientIp,
  isTrustedInternalRequest,
  MOBILE_CLIENT_ID,
  NOVA2_CLIENT_ID,
  NOVA_FILM_CLIENT_ID,
  getNovaClientId,
  hasValidCertHeader,
  DEFAULT_MIN_MOBILE_VERSION,
  DEFAULT_MIN_NOVA_FILM_VERSION,
  LATEST_NOVA_FILM_VERSION,
  isOutdatedMobileUserAgent,
  getDeviceUserTokenInfo,
  validateDownloadToken,
  MOBILE_PACKAGE_NAME,
  OFFICIAL_ANDROID_CERT_SHA256,
  accountScopeGuard,
  mediaAuthorizationKind,
  recordMediaAuth,
  mediaAuthStatsSnapshot,
  noteAuthenticatedClientIp,
  isDirectLoopbackRequest,
  checkAppSecret,
} from "./lib/security.js";

// ── المسارات التي تتطلب توكن صالح ──
const PROTECTED_PATHS = [
  "/api/anime/fetch-source",
  "/api/anime/sources-stream",
  "/api/anime/download-mp4",
  "/api/animation/sources-stream",
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function createApp(): Promise<Express> {
  assertSecurityConfig();
  const app: Express = express();

  // ثق بـ Nginx كـ reverse proxy (لقراءة X-Forwarded-For بأمان)
  app.set("trust proxy", 1);

  app.use(
    pinoHttp({
      logger,
      serializers: {
        req(req) {
          return { id: req.id, method: req.method, url: req.url?.split("?")[0] };
        },
        res(res) {
          return { statusCode: res.statusCode };
        },
      },
    }),
  );

  // ── Security Headers (helmet-equivalent) ────────────────────────────────────
  app.use((_req, res, next) => {
    res.removeHeader("X-Powered-By");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://cdn.jsdelivr.net https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com; media-src 'self' blob: data: https:; connect-src 'self' https: wss: blob:; worker-src 'self' blob:; frame-src 'self' https://accounts.google.com https://www.youtube.com https://www.youtube-nocookie.com https:; frame-ancestors 'self'; base-uri 'self'; object-src 'none';",
    );
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  // ── CORS — السماح للواجهة الأمامية وتطبيق الموبايل فقط ─────────────────────
  // Native players forward the provider's Referer/Origin headers to the
  // media proxy (for example megaplay.buzz). Those origins must never be
  // allowed to call the application API, but they also must not be rejected
  // by this global CORS guard before the proxy can handle the request.
  const MEDIA_PROXY_PATH = /^(?:\/d\/[A-Za-z0-9_-]{12,32}\/[^/]+$|\/api\/(?:(?:anime|animation|film)\/(?:hls-proxy|video-proxy|seg-proxy|download-mp4)|tg-media\/(?:stream|poster|manga-page)\/.+)$)/;
  const ALLOWED_ORIGINS = new Set([
    process.env.FRONTEND_ORIGIN || "",
    process.env.APP_DOMAIN ? `https://${process.env.APP_DOMAIN}` : "",
    "https://anime-nova.top",
    "https://animenovaa.duckdns.org",
    process.env.NODE_ENV !== "production" && process.env.APP_DOMAIN
      ? `http://${process.env.APP_DOMAIN}`
      : "",
    // Replit dev domains
    process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}` : "",
    ...(process.env.REPLIT_DOMAINS?.split(",").map(d => `https://${d.trim()}`) ?? []),
    // AniNeko/AnimeKai WebView players make same-API requests with their
    // embed origin. Keep this explicit instead of opening production CORS.
    "https://otakuvid.online",
    "https://otakuhg.online",
    "https://www3.anikai.cc",
  ].filter(Boolean));

  const corsOptions = {
    origin: (origin, cb) => {
      // السماح للطلبات بدون origin (mobile apps, curl, server-to-server)
      if (!origin) return cb(null, true);
      if (ALLOWED_ORIGINS.has(origin)) return cb(null, true);
      // Development-only origins. Never keep these wildcards in production.
      if (process.env.NODE_ENV !== "production") {
        if (origin.endsWith(".replit.dev") || origin.endsWith(".repl.co") || origin.endsWith(".replit.app")) {
          return cb(null, true);
        }
        if (origin.includes("localhost") || origin.includes("127.0.0.1")) return cb(null, true);
      }
      // Exact HTTPS origin used by the mobile WebView players.
      if (origin === "https://nova-player.local") {
        return cb(null, true);
      }
      cb(new Error(`CORS: ${origin} غير مسموح`));
    },
    credentials: true,
  };

  app.use((req, res, next) => {
    if (MEDIA_PROXY_PATH.test(req.path)) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Range, Content-Type, X-App-Token, X-Download-Token",
      );
      res.setHeader(
        "Access-Control-Expose-Headers",
        "Accept-Ranges, Content-Length, Content-Range, Content-Type, Content-Disposition",
      );
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      next();
      return;
    }
    cors(corsOptions)(req, res, next);
  });

  // ── Global Rate Limit — 300 طلب/دقيقة لكل IP ──
  // Media segments are not API calls: one active viewer (plus seeks and
  // several viewers behind one shared/NAT IP) legitimately requests far
  // more than 300 segment/manifest/range responses per minute. They get a
  // separate, still bounded bucket; downstream token/encrypted-URL/grace
  // authorization is unchanged, so this does not open the proxy.
  const POSTER_IMAGE_PATH = /^\/api\/(?:dubbed\/(?:animezid\/poster|carateen\/poster|sd2\/poster|img)|source-catalog\/tmdb-poster\/|tg-media\/poster\/|avatars\/|film\/poster(?:\?|$))/;
  const MEDIA_STREAM_PATH = /^(?:\/d\/[A-Za-z0-9_-]{12,32}\/[^/]+$|\/api\/(?:(?:anime|animation)\/(?:seg-proxy|hls-proxy|video-proxy)|aw-dubbed\/mf-stream|tg-media\/stream\/.+)$)/;
  app.use(async (req, res, next) => {
    if (isTrustedInternalRequest(req)) return next();
    const ip = getClientIp(req);
    if (POSTER_IMAGE_PATH.test(req.path)) {
      if (!checkRateLimit(`poster:${ip}`, 2400, 60_000)) {
        res.setHeader("Retry-After", "60");
        res.status(429).json({ error: "Too many poster requests." });
        return;
      }
      next();
      return;
    }
    if (MEDIA_STREAM_PATH.test(req.path)) {
      if (!checkRateLimit(`media:${ip}`, 6000, 60_000)) {
        res.setHeader("Retry-After", "60");
        res.status(429).json({ error: "Too many media requests. Please slow down." });
        return;
      }
      next();
      return;
    }
    if (!checkRateLimit(`global:${ip}`, 300, 60_000)) {
      res.setHeader("Retry-After", "60");
      res.status(429).json({ error: "Too many requests. Please slow down." });
      return;
    }
    next();
  });

  // Keep request bodies bounded. Large media never belongs in the API body;
  // it must be streamed through the dedicated proxy routes.
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: false, limit: "64kb" }));

  // A malformed client body is a 400, not an internal server failure. In
  // particular, never turn JSON parser noise into a Telegram alert storm.
  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
      res.status(400).json({ error: "Invalid JSON request body" });
      return;
    }
    next(err);
  });

  setupSession(app);
  // فصل الحسابات كلياً: توكن أنمي نوفا لا يعمل في نوفا فيلم والعكس.
  app.use(accountScopeGuard);
  registerEmailAuthRoutes(app);
  registerGoogleAuthRoutes(app);
  registerGithubAuthRoutes(app);
  registerWebAdminRoutes(app);

  // ── توكن المصادقة وتحديثات OTA الهوائية (تسبق Middleware الحماية) ──
  app.use(authTokenRouter);
  app.use("/api/ota", otaRouter);
  app.use("/api/avatars", avatarsRouter);
  app.use("/api/ota-film", otaFilmRouter);
  app.use("/api/media-vault", mediaVaultRouter);

  // ── Mobile release gate ───────────────────────────────────────────────────
  // Web requests remain public as before. Any request identifying itself as the
  // mobile client must prove its release identity and carry a valid app token
  // before it can receive config, catalog, posters, sources, or playback data.
  // Background MP4 downloads may additionally use their longer-lived lease.
  app.use(async (req, res, next) => {
    const clientHeader = req.headers["x-nova-client"];
    const isMediaProxyRequest = MEDIA_PROXY_PATH.test(req.path);
    const outdatedUa = isOutdatedMobileUserAgent(req.headers["user-agent"]);
    const isMobileClient =
      clientHeader === MOBILE_CLIENT_ID ||
      (Array.isArray(clientHeader) && clientHeader.includes(MOBILE_CLIENT_ID)) ||
      clientHeader !== undefined ||
      outdatedUa;
    if (!isMobileClient) return next();

    const identity =
      clientHeader !== undefined
        ? validateMobileAppIdentity(req.headers)
        : ({ ok: false, code: "APP_UPDATE_REQUIRED" } as const);

    // Hard kill-switch: outdated (<1.0.12) or tampered/re-signed APKs are strictly blocked
    // on EVERY route (catalog, images, posters, manga, dubbed, video/HLS proxies, servers).
    // For outdated builds hitting GET /api/config only, return a hard lockdown config payload
    // (maintenanceMode=true, forceUpdate=true, all sources disabled) so old builds show the
    // mandatory update screen pointing to anime-nova.top/app instead of loading anything.
    if (!identity.ok) {
      const isConfigCheck = req.method === "GET" && req.path === "/api/config";
      if (isConfigCheck && identity.code === "APP_UPDATE_REQUIRED") {
        res.status(200).json({
          version: "1.0.16",
          latestVersion: "1.0.16",
          latestVersionCode: 17,
          minVersion: DEFAULT_MIN_MOBILE_VERSION,
          apkUrl: "https://anime-nova.top/nova.apk?v=1.0.16",
          tvDownloaderCode: "2576388",
          forceUpdate: true,
          officialDownloadRequired: true,
          maintenanceMode: true,
          maintenanceMessage:
            "⚠️ هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً.\nيرجى تحميل النسخة الرسمية (v1.0.16) من الموقع الرسمي: anime-nova.top/app\nللتلفاز Android TV (كود Downloader: 2576388): إذا حدثت فوق نسخة قديمة واستمرت الرسالة، احذف التطبيق القديم أولاً ثم أعد التثبيت.",
          updateTitle: "تحديث إجباري — تم إيقاف هذه النسخة نهائياً",
          updateMessage:
            "هذه النسخة قديمة أو غير رسمية ولا تعمل بعد الآن. حمّل النسخة الرسمية (v1.0.16) من موقع انمي نوفا الرسمي (وللتلفاز احذف النسخة القديمة أولاً ثم ثبّت بالكود 2576388).",
          updateChangelog: [
            "تم إيقاف النسخ القديمة والمعدّلة نهائياً لحماية المستخدمين",
            "حمّل النسخة الرسمية الآمنة والمجانية بدون إعلانات من anime-nova.top/app",
          ],
          sources: {},
          features: {
            comments: false,
            watchHistory: false,
            subscriptions: false,
            downloads: false,
            animationSection: false,
          },
          announcements: [],
        });
        return;
      }
      if (isMediaProxyRequest) {
        console.warn(`[mobile-gate] rejected media path=${req.path} code=${identity.code}`);
      }
      const rawUa = req.headers["user-agent"];
      const uaStr = Array.isArray(rawUa) ? rawUa[0] : rawUa;
      const isFilmClient =
        clientHeader === NOVA_FILM_CLIENT_ID ||
        (Array.isArray(clientHeader) && clientHeader.includes(NOVA_FILM_CLIENT_ID)) ||
        /\bNovaFilm\//i.test(String(uaStr || ""));
      const filmMin = process.env.NOVA_FILM_MIN_VERSION?.trim() || DEFAULT_MIN_NOVA_FILM_VERSION;
      const filmLatest = process.env.NOVA_FILM_LATEST_VERSION?.trim() || LATEST_NOVA_FILM_VERSION;
      res.status(403).json({
        error: isFilmClient
          ? `هذه النسخة من NOVA FILM قديمة أو غير صالحة. يرجى التحديث إلى الإصدار v${filmLatest}.`
          : identity.code === "APK_TAMPERED"
            ? "تم اكتشاف تعديل غير مصرح به على التطبيق. حمّل النسخة الرسمية من anime-nova.top/app"
            : "هذه النسخة قديمة أو غير رسمية وتم إيقافها نهائياً. حمّل النسخة الرسمية من anime-nova.top/app",
        code: identity.code,
        officialDownloadRequired: true,
        minVersion: isFilmClient ? filmMin : DEFAULT_MIN_MOBILE_VERSION,
        ...(isFilmClient ? { latestVersion: filmLatest } : {}),
        apkUrl: "https://anime-nova.top/nova.apk?v=1.0.16",
        officialUrl: "https://anime-nova.top/app",
      });
      return;
    }

    const tokenHeader = req.headers["x-app-token"];
    const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
    const downloadTokenHeader = req.headers["x-download-token"];
    const downloadToken = (Array.isArray(downloadTokenHeader) ? downloadTokenHeader[0] : downloadTokenHeader) || (req.query.dlToken as string) || (req.query.downloadToken as string);
    const hasValidMediaToken =
      validateAnonToken(token || "") ||
      (isMediaProxyRequest && validateDownloadToken(downloadToken || ""));
    if (!hasValidMediaToken) {
      if (isMediaProxyRequest) {
        console.warn(`[mobile-gate] rejected media path=${req.path} code=INVALID_TOKEN hasAppToken=${Boolean(token)} hasDownloadToken=${Boolean(downloadToken)}`);
      }
      res.status(403).json({
        error: "انتهت جلسة التطبيق المؤقتة. جارٍ تجديد الجلسة تلقائياً.",
        code: "INVALID_TOKEN",
      });
      return;
    }

    // Linked-device tokens are stateful at the device-link layer: revocation on the phone
    // must take effect on the next request, unlike the normal stateless mobile token.
    const userTokenHeader = req.headers["x-user-token"];
    const userToken = Array.isArray(userTokenHeader) ? userTokenHeader[0] : userTokenHeader;
    const deviceToken = getDeviceUserTokenInfo(userToken);
    if (deviceToken) {
      const linked = await sbSelect("linked_devices", {
        user_id: `eq.${deviceToken.userId}`,
        device_id: `eq.${deviceToken.deviceId}`,
        revoked_at: "is.null",
      }, { limit: 1 });
      if (!linked.length) {
        res.status(403).json({
          error: "تم إلغاء ربط هذا الجهاز من الهاتف.",
          code: "DEVICE_REVOKED",
        });
        return;
      }
    }
    next();
  });


  // ── Scope separation + film-source protection + scraper rate limits ──────
  // NOVA FILM has no web client: every /api/film/* route except the minimal
  // public config and the allowlisted poster proxy requires a valid film
  // identity AND a valid app token, even when disguised as a web request.
  // That also blocks an Anime NOVA identity from opening film routes.
  // A film identity cannot open Anime catalog/source routes, except the
  // shared playback/subtitle infrastructure the film app legitimately uses
  // (proxies, subtitles, StarDima resolve, latest-episodes sync).
  // Nova2 (no shipped client found) needs a valid cert on source routes.
  const FILM_PUBLIC_PATH = /^\/api\/film\/(?:config|poster|sub-vtt)\/?$/;
  const FILM_SHARED_ANIME_PATH =
    /^\/api\/anime\/(?:hls-proxy|video-proxy|seg-proxy|download-mp4|proxy-text|translate-vtt|translate-vtt-stream|subtitle-tracks|subtitles|translate|skip-times|stardima\/resolve|whisper-transcribe|whisper-detect|anslayer-latest)(?:\/|$)/;
  const SOURCE_EXTRACTION_PATH =
    /^\/api\/(?:film\/(?:sources-stream|source-resolve|download-mp4)|anime\/(?:fetch-source|sources-stream|extract-video|stardima\/resolve)|animation\/(?:sources-stream|source-resolve))(?:\/|$)/;
  const SEARCH_BROWSE_PATH =
    /^\/api\/(?:film\/(?:search|browse|home|detail|season)|animation\/(?:search|browse)|anime\/title-ar\/search|search\/unified)(?:\/|$)/;
  app.use((req, res, next) => {
    const p = req.path;
    const isFilmPath = p === "/api/film" || p.startsWith("/api/film/");
    const isAnimePath = p === "/api/anime" || p.startsWith("/api/anime/");
    const isSourcePath = SOURCE_EXTRACTION_PATH.test(p);
    const isSearchPath = SEARCH_BROWSE_PATH.test(p);
    if (!isFilmPath && !isAnimePath && !isSourcePath && !isSearchPath) return next();
    if (isTrustedInternalRequest(req)) return next();

    const clientId = getNovaClientId(req.headers);
    const ip = getClientIp(req);

    // Scraper limits: tighter than the global 300/min, per IP + identity.
    // Source extraction is expensive (90/min); search/browse 180/min.
    // Normal viewing uses a handful of these per episode.
    if (isSourcePath || isSearchPath) {
      const bucket = isSourcePath ? "srcx" : "srch";
      const limit = isSourcePath ? 90 : 180;
      if (!checkRateLimit(`${bucket}:${ip}:${clientId || "web"}`, limit, 60_000)) {
        res.setHeader("Retry-After", "60");
        res.status(429).json({
          error: "Too many source/search requests. Please slow down and try again in a minute.",
          code: "RATE_LIMITED",
          retryAfterSeconds: 60,
        });
        return;
      }
    }

    if (isFilmPath && !FILM_PUBLIC_PATH.test(p)) {
      const identity = validateMobileAppIdentity(req.headers);
      // Media downloads may run in a native player/downloader that carries
      // only the download lease (issued solely to a validated mobile
      // identity) instead of identity headers.
      const dlHeader0 = req.headers["x-download-token"];
      const dlLease = (Array.isArray(dlHeader0) ? dlHeader0[0] : dlHeader0) || (req.query.dlToken as string) || (req.query.downloadToken as string) || "";
      if (p === "/api/film/download-mp4" && clientId !== NOVA_FILM_CLIENT_ID && validateDownloadToken(dlLease, "film")) {
        return next();
      }
      if (clientId !== NOVA_FILM_CLIENT_ID || !identity.ok) {
        res.status(403).json({
          error: "Access denied. Use the official NOVA FILM app.",
          code: identity.ok ? "WRONG_APP_SCOPE" : identity.code,
        });
        return;
      }
      const tokenHeader = req.headers["x-app-token"];
      const token = (Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader) || (req.query._tok as string) || "";
      const dlHeader = req.headers["x-download-token"];
      const downloadToken = (Array.isArray(dlHeader) ? dlHeader[0] : dlHeader) || (req.query.dlToken as string) || (req.query.downloadToken as string) || "";
      if (!validateAnonToken(token, "film") && !(p === "/api/film/download-mp4" && validateDownloadToken(downloadToken, "film"))) {
        res.status(403).json({
          error: "انتهت جلسة التطبيق المؤقتة. جارٍ تجديد الجلسة تلقائياً.",
          code: "INVALID_TOKEN",
        });
        return;
      }
      return next();
    }

    if (isAnimePath && clientId === NOVA_FILM_CLIENT_ID && !FILM_SHARED_ANIME_PATH.test(p)) {
      res.status(403).json({
        error: "Access denied. This route belongs to Anime NOVA.",
        code: "WRONG_APP_SCOPE",
      });
      return;
    }

    if (isSourcePath && clientId === NOVA2_CLIENT_ID && !hasValidCertHeader(req.headers)) {
      res.status(403).json({
        error: "Access denied. A verified official build is required for sources.",
        code: "APK_TAMPERED",
      });
      return;
    }

    next();
  });

  // ── Middleware حماية المسارات الحساسة ──
  app.use((req, res, next) => {
    const p = req.path; // مثال: /api/anime/fetch-source
    if (!PROTECTED_PATHS.some(pp => p.startsWith(pp))) return next();

    // السماح للطلبات الداخلية المباشرة من نفس السيرفر فقط (بدون المرور عبر Nginx)
    if (isTrustedInternalRequest(req)) return next();

    const ip = getClientIp(req);

    // Rate limit: 120 طلب/دقيقة لكل IP
    if (!checkRateLimit(`src:${ip}`, 120, 60_000)) {
      res.status(429).json({ error: "Too many requests. Please slow down." });
      return;
    }

    // التحقق من التوكن (header أو query param)
    const token =
      (req.headers["x-app-token"] as string) ||
      (req.query._tok as string) || "";
    const downloadToken = (req.headers["x-download-token"] as string) || (req.query.dlToken as string) || (req.query.downloadToken as string);

    if (!validateAnonToken(token, "anime") && !(p === "/api/anime/download-mp4" && validateDownloadToken(downloadToken || "", "anime"))) {
      res.status(403).json({
        error: "Access denied. Use the official Anime NOVA app.",
        code: "INVALID_TOKEN",
      });
      return;
    }

    next();
  });


  // ── Critical-surface guard (SSRF / open-proxy / VIP enumeration / relay) ──
  // Shipped players/images send no token on proxy URLs, so media routes
  // accept: valid app/download token (header or _tok/dlToken), a
  // server-issued AES-GCM encrypted url param, or a recently-authenticated
  // client IP (transitional grace, 30 min). probe/test-embed and the
  // env/db relays never accept grace or anon tokens.
  const ADMIN_ONLY_PATH = /^\/api\/anime\/(?:probe|test-embed)$/;
  const RELAY_PATH = /^\/api\/(?:admin\/env-relay|db-relay(?:\/|$))/;
  const MEDIA_AUTH_PATH =
    /^\/api\/(?:(?:anime|animation)\/(?:hls-proxy|video-proxy|seg-proxy|proxy-text)|manga\/(?:image-proxy|img-proxy)|dubbed\/(?:[^/]+\/)?watch-src|aw-dubbed\/watch-src|dubbed\/sd2\/servers|anime\/(?:extract-video|whisper-transcribe|whisper-detect))$|^\/proxy\/hls$/;
  app.use((req, res, next) => {
    // Any request carrying a valid token refreshes its IP grace window.
    const tokH = req.headers["x-app-token"];
    const tok = (Array.isArray(tokH) ? tokH[0] : tokH) || (req.query._tok as string) || "";
    const dlH = req.headers["x-download-token"];
    const dlTok = (Array.isArray(dlH) ? dlH[0] : dlH) || (req.query.dlToken as string) || "";
    if ((tok && validateAnonToken(tok)) || (dlTok && validateDownloadToken(dlTok))) {
      noteAuthenticatedClientIp(getClientIp(req));
    }
    const p = req.path;
    if (ADMIN_ONLY_PATH.test(p)) {
      const secretH = req.headers["x-admin-secret"] || req.headers["x-relay-secret"];
      const secret = Array.isArray(secretH) ? secretH[0] : secretH;
      if (isTrustedInternalRequest(req) || isDirectLoopbackRequest(req) || checkAppSecret(secret)) return next();
      res.status(403).json({ error: "Access denied.", code: "ADMIN_ONLY" });
      return;
    }
    if (RELAY_PATH.test(p)) {
      if (isDirectLoopbackRequest(req)) return next();
      res.status(403).json({ error: "Access denied.", code: "RELAY_DISABLED" });
      return;
    }
    if (MEDIA_AUTH_PATH.test(p) && req.method !== "OPTIONS") {
      const kind = mediaAuthorizationKind(req as any);
      const routeKind = p.includes("seg-proxy") ? "seg" : p.includes("hls-proxy") || p === "/proxy/hls" ? "hls" : p.includes("video-proxy") ? "video" : p.includes("watch-src") ? "watch" : p.includes("proxy-text") ? "text" : "other";
      const ua = String(req.headers["user-agent"] || "");
      const appScope = String(req.headers["x-nova-client"] || "") === "nova-film-mobile-v1" || /NovaFilm\//i.test(ua) ? "film" : /NovaAnime\//i.test(ua) ? "anime" : "web";
      recordMediaAuth(kind, appScope, routeKind);
      if (!kind) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.status(403).json({
          error: "انتهت جلسة التطبيق المؤقتة. جارٍ تجديد الجلسة تلقائياً.",
          code: "INVALID_TOKEN",
        });
        return;
      }
      if (kind === "token" || kind === "download" || kind === "encrypted") {
        noteAuthenticatedClientIp(getClientIp(req));
      }
    }
    next();
  });

  // Allow Googlebot to read API data during JS rendering, but never index raw JSON endpoints
  app.use("/api", (_req, res, next) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });

  app.get("/api/admin/media-auth-stats", (req, res) => {
    const secretH = req.headers["x-admin-secret"] || req.headers["x-relay-secret"];
    const secret = Array.isArray(secretH) ? secretH[0] : secretH;
    if (!isDirectLoopbackRequest(req) && !checkAppSecret(secret)) {
      res.status(403).json({ error: "Access denied.", code: "ADMIN_ONLY" });
      return;
    }
    res.json(mediaAuthStatsSnapshot());
  });

  app.use("/api/film", filmRouter);
  app.use("/api", router);
  app.use("/api/push", pushRouter);
  app.use("/api", pushRouter);
  app.use("/api", newsRouter);
  app.use("/api", notificationsRouter);
  app.use("/api", userdataRouter);
  app.use("/api", customListsRouter);
  app.use("/api", publicProfileRouter);
  app.use("/api", leaderboardRouter);
  app.use("/api", deviceLinkRouter);
  app.use("/api", commentsRouter);
  app.use("/api", analyticsRouter);
  app.use("/api", adminRouter);
  app.use("/api", dbRelayRouter);
  app.use(reportRouter);
  app.use(telegramRouter);
  app.use(telegramStorageRouter);
  app.use("/api/crash-report", crashReportRouter);
  // Manifest-only proxy used by the mobile AniNeko player. Segment URLs are
  // rewritten to absolute upstream URLs and are fetched directly by ExoPlayer.
  app.use(dlTicketRouter);
  app.use(hlsProxyRouter);

  // ── Proxy /nova-mobile/* → port 3000 (Nova Mobile static server) ──
  app.use("/nova-mobile", (req, res) => {
    const qs = req.url.includes("?") ? req.url.substring(req.url.indexOf("?")) : "";
    const target = `http://127.0.0.1:3000/nova-mobile${req.path}${qs}`;
    const proxyReq = http.request(
      target,
      { method: req.method, headers: { ...req.headers, host: "127.0.0.1:3000" } },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode!, proxyRes.headers as any);
        proxyRes.pipe(res, { end: true });
      }
    );
    proxyReq.on("error", () => {
      if (!res.headersSent) res.status(502).send("Nova Mobile غير متاح حالياً");
    });
    req.pipe(proxyReq, { end: true });
  });

  // Serve built frontend in production
  const frontendDist = path.resolve(__dirname, "../../anime-scraper/dist/public");
  const publicApkDir = "/opt/anime-nova/public";

  // Serve official APK endpoints (/nova.apk for Android TV Downloader 2576388, /Anime-Nova.apk for web/mobile)
  // with strict no-cache headers so Downloader & browsers always fetch the latest v1.0.7 build.
  app.get(["/nova.apk", "/Anime-Nova.apk", "/Anime-Nova-TV.apk", "/Anime Nova.apk"], (req, res, next) => {
    res.setHeader("Cache-Control", "public, max-age=60, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "application/vnd.android.package-archive");
    const requestedFile = decodeURIComponent(req.path.replace(/^\/+/, ""));
    const candidates = [
      path.join(publicApkDir, requestedFile),
      path.join(publicApkDir, "nova.apk"),
      path.join(publicApkDir, "Anime-Nova.apk"),
      path.join(publicApkDir, "Anime Nova.apk"),
      path.join(frontendDist, requestedFile),
      path.join(frontendDist, "nova.apk"),
      path.join(frontendDist, "Anime-Nova.apk"),
    ];
    const trySend = (idx: number) => {
      if (idx >= candidates.length) {
        next();
        return;
      }
      res.sendFile(candidates[idx], (err) => {
        if (err) trySend(idx + 1);
      });
    };
    trySend(0);
  });

  app.get("/api/apk-info", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.json({
      version: APP_VERSION,
      versionCode: 11,
      downloaderCode: "2576388",
      downloaderShortUrl: "https://aftv.news/2576388",
      tvDirectUrl: `${SITE_BASE}/nova.apk?v=${APP_VERSION}`,
      mobileDirectUrl: `${SITE_BASE}/Anime-Nova.apk?v=${APP_VERSION}`,
    });
  });

  // Hashed assets (JS/CSS with content hash) → cache 1 year, immutable
  app.use("/assets", express.static(path.join(frontendDist, "assets"), {
    maxAge: "1y",
    immutable: true,
    etag: false,
  }));
  // Android App Links verification (enables direct app opening from https://anime-nova.top Telegram links)
  app.get("/.well-known/assetlinks.json", (_req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(
      buildAndroidAssetLinks({
        packageNames: [MOBILE_PACKAGE_NAME],
        sha256CertFingerprints: [OFFICIAL_ANDROID_CERT_SHA256],
      }),
    );
  });

  // Dynamic sitemap.xml & robots.txt (must precede static files so /app + 100 anime URLs are always served)
  app.use(sitemapRouter);

  // Dynamic SSR SEO injection for /, /app, /browse, /manga, /spacetoon, /cartoon, /animation, /updates, /schedule, /seasons, /upcoming, /search, /anime/:id
  interface ResolvedAnimeSeoMeta {
    titleAr: string;
    titleEn: string;
    description: string;
    genres: string[];
    episodes: number | null;
    seasonYear: number | null;
    averageScore: number | null;
    confirmedNotFound: boolean;
  }
  const _animeSeoExtraCache = new Map<number, ResolvedAnimeSeoMeta & { ts: number }>();
  interface ResolvedMangaSeoMeta {
    title: string;
    description: string;
    cover: string;
    chaptersCount: number;
  }
  const _mangaSeoCache = new Map<string, ResolvedMangaSeoMeta & { ts: number }>();
  const resolveMangaSeoMeta = async (rawId: string): Promise<ResolvedMangaSeoMeta | null> => {
    const mangaId = decodeURIComponent(String(rawId || "").trim());
    if (!mangaId) return null;
    const cached = _mangaSeoCache.get(mangaId);
    if (cached && Date.now() - cached.ts < 6 * 3_600_000) {
      return { title: cached.title, description: cached.description, cover: cached.cover, chaptersCount: cached.chaptersCount };
    }
    try {
      const internalPort = Number(process.env.PORT || 8080);
      const r = await fetch(`http://127.0.0.1:${internalPort}/api/manga/detail?id=${encodeURIComponent(mangaId)}`, {
        signal: AbortSignal.timeout(1800),
      });
      if (!r.ok) return null;
      const d = (await r.json()) as any;
      const m = d?.manga || d || {};
      const title = String(m?.title_ar || m?.title?.english || m?.title?.romaji || m?.title || "").trim();
      const rawDesc = String(m?.description_ar || m?.description || m?.synopsis || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 320);
      const cover = String(m?.coverImage?.extraLarge || m?.coverImage?.large || m?.cover || m?.poster || "").trim();
      const chList = Array.isArray(d?.chapters) ? d.chapters : Array.isArray(d?.chaptersList) ? d.chaptersList : Array.isArray(m?.chapters) ? m.chapters : [];
      if (title) {
        const meta: ResolvedMangaSeoMeta = { title, description: rawDesc, cover, chaptersCount: chList.length };
        _mangaSeoCache.set(mangaId, { ...meta, ts: Date.now() });
        return meta;
      }
      return null;
    } catch {
      return null;
    }
  };
  const escHtmlAttr = (v: string): string =>
    String(v || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const resolveAnimeSeoMeta = async (animeId: number): Promise<ResolvedAnimeSeoMeta> => {
    const local = await getAnimeSeoEntryById(animeId);
    const cached = _animeSeoExtraCache.get(animeId);
    const cacheTtl = (cached?.description || cached?.confirmedNotFound) ? 6 * 3_600_000 : 60_000;
    if (cached && Date.now() - cached.ts < cacheTtl) {
      return {
        titleAr: cached.titleAr,
        titleEn: cached.titleEn,
        description: cached.description,
        genres: cached.genres,
        episodes: cached.episodes,
        seasonYear: cached.seasonYear,
        averageScore: cached.averageScore,
        confirmedNotFound: cached.confirmedNotFound,
      };
    }

    const trendingCached = getCachedTrendingAnimeMeta(animeId);
    let titleEn = local?.titleEn || trendingCached?.titleEn || "";
    let titleAr = local?.titleAr || "";
    let description = trendingCached?.description || "";
    let genres: string[] = trendingCached?.genres || [];
    let episodes: number | null = trendingCached?.episodes ?? null;
    let seasonYear: number | null = trendingCached?.seasonYear ?? null;
    let averageScore: number | null = trendingCached?.averageScore ?? null;
    let confirmedNotFound = false;

    if (!titleAr && trendingCached?.titleEn) {
      try {
        titleAr = await getArabicAnimeTitleById(animeId, {
          english: trendingCached.titleEn,
          romaji: trendingCached.titleEn,
          native: trendingCached.titleNative,
        });
      } catch {}
    }

    // If we already have full trending metadata or local title+description, skip upstream fetch
    if (!titleEn || !description) {
      try {
        const resp = await fetch("https://graphql.anilist.co", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            query:
              "query($id:Int){Media(id:$id,type:ANIME){id title{english romaji native} synonyms description(asHtml:false) genres episodes seasonYear averageScore}}",
            variables: { id: animeId },
          }),
          signal: AbortSignal.timeout(4000),
        });
        if (resp.status === 404) {
          confirmedNotFound = true;
        } else if (resp.ok) {
          const json = (await resp.json()) as any;
          const m = json?.data?.Media;
          if (m) {
            titleEn = m.title?.english || m.title?.romaji || titleEn;
            description = String(m.description || "").replace(/\s+/g, " ").trim().slice(0, 360) || description;
            if (Array.isArray(m.genres) && m.genres.length > 0) {
              genres = m.genres.filter((g: unknown) => typeof g === "string");
            }
            if (Number.isInteger(m.episodes)) episodes = m.episodes;
            if (Number.isInteger(m.seasonYear)) seasonYear = m.seasonYear;
            if (Number.isInteger(m.averageScore)) averageScore = m.averageScore;
            if (!titleAr) {
              titleAr = await getArabicAnimeTitleById(animeId, {
                english: m.title?.english,
                romaji: m.title?.romaji,
                native: m.title?.native,
                synonyms: m.synonyms,
              });
            }
          } else if (Array.isArray(json?.errors) && json.errors.some((e: any) => e?.status === 404)) {
            confirmedNotFound = true;
          } else if (json?.data && json.data.Media === null) {
            confirmedNotFound = true;
          }
        }
      } catch {
        // Network timeout or transient AniList error: NEVER mark confirmedNotFound
      }
    }

    const resolved: ResolvedAnimeSeoMeta = {
      titleAr,
      titleEn,
      description,
      genres,
      episodes,
      seasonYear,
      averageScore,
      confirmedNotFound,
    };
    if (titleAr || titleEn || confirmedNotFound) {
      _animeSeoExtraCache.set(animeId, { ...resolved, ts: Date.now() });
    }
    return resolved;
  };

  interface RenderedSeoPage {
    status: number;
    html: string;
    robots: string;
    cacheControl: string;
  }

  const renderSeoHtml = async (reqPath: string): Promise<RenderedSeoPage | null> => {
    try {
      const rawHtml = fs.readFileSync(path.join(frontendDist, "index.html"), "utf8");
      const routeInfo = classifySpaRoute(reqPath);
      const cleanPath = routeInfo.cleanPath;
      let canonicalPathForHreflang = cleanPath;
      let canonicalUrl = buildCanonicalUrl(cleanPath, SITE_BASE);
      let status = routeInfo.status;
      let robots = routeInfo.robots;
      let upstreamFallback = false;

      let title = SEO_DEFAULTS.home.title;
      let desc = SEO_DEFAULTS.home.description;
      let ogImage = `${SITE_BASE}/opengraph.jpg`;
      let ogImageAlt = SEO_DEFAULTS.home.imageAlt;
      let ogSiteName = "انمي نوفا";
      let rootSeoHtml = "";
      let animeName = "";
      let animeGenres: string[] = [];
      let animeEpisodes: number | null = null;
      let animeYear: number | null = null;
      let mangaName = "";
      const faqHtmlBlock = `<section aria-label="الأسئلة الشائعة"><h2>الأسئلة الشائعة حول انمي نوفا (Anime Nova)</h2>${OFFICIAL_FAQ_ITEMS.map((item) => `<article><h3>${escHtmlAttr(item.question)}</h3><p>${escHtmlAttr(item.answer)}</p></article>`).join("")}</section>`;

      const filmFaqHtmlBlock = `<section aria-label="الأسئلة الشائعة حول نوفا فيلم"><h2>الأسئلة الشائعة حول نوفا فيلم (Nova Film)</h2>${FILM_FAQ_ITEMS.map((item) => `<article><h3>${escHtmlAttr(item.question)}</h3><p>${escHtmlAttr(item.answer)}</p></article>`).join("")}</section>`;

      const navFooter = `<nav aria-label="أقسام انمي نوفا"><ul>
        <li><a href="${SITE_BASE}/">الرئيسية - انمي نوفا</a></li>
        <li><a href="${SITE_BASE}/app">تحميل تطبيق انمي نوفا للأندرويد والتلفاز (APK v${APP_VERSION})</a></li>
        <li><a href="${SITE_BASE}/film">تحميل تطبيق نوفا فيلم للأفلام والدراما والأنيميشن (Nova Film APK v${FILM_VERSION})</a></li>
        <li><a href="${SITE_BASE}/browse">تصفح مكتبة الأنمي المترجم</a></li>
        <li><a href="${SITE_BASE}/manga">مكتبة المانجا والمانهوا المترجمة</a></li>
        <li><a href="${SITE_BASE}/dubbed">الأنمي والكرتون المدبلج وسبيستون</a></li>
        <li><a href="${SITE_BASE}/spacetoon">مسلسلات وأفلام سبيستون المدبلجة</a></li>
        <li><a href="${SITE_BASE}/latest">أحدث حلقات الأنمي اليوم</a></li>
        <li><a href="${SITE_BASE}/schedule">جدول مواعيد عرض الأنمي الأسبوعي</a></li>
        <li><a href="${SITE_BASE}/updates">تحديثات وإصدارات انمي نوفا</a></li>
      </ul></nav>`;

      const animeMatch = cleanPath.match(/^\/anime\/(\d+)$/);
      const mangaMatch = cleanPath.match(/^\/manga\/([^/]+)$/);
      const categoryPage = getCategorySeoPage(cleanPath, SITE_BASE);
      if (status === 404) {
        title = "الصفحة غير موجودة (404) | انمي نوفا";
        desc = "عذراً، الصفحة التي تبحث عنها غير موجودة على موقع أنمي نوفا.";
        rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
          <h1>الصفحة غير موجودة (404)</h1>
          <p>لم نتمكن من العثور على الصفحة المطلوبة. يمكنك العودة إلى الصفحة الرئيسية أو تحميل تطبيق أنمي نوفا.</p>
          ${navFooter}
        </main>`;
      } else if (cleanPath === "/app") {
        title = SEO_DEFAULTS.app.title;
        desc = SEO_DEFAULTS.app.description;
        ogImageAlt = SEO_DEFAULTS.app.imageAlt;
        rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
          <h1>تحميل تطبيق انمي نوفا الرسمي للأندرويد والتلفاز الذكي (Anime Nova APK v${APP_VERSION})</h1>
          <p>حمّل <strong>تطبيق انمي نوفا (أنمي نوفا - Anime Nova)</strong> الرسمي مجاناً لهواتف الأندرويد وشاشات Android TV و Google TV و Fire TV عبر <strong>كود Downloader: 2576388</strong> أو الرابط المباشر <a href="https://aftv.news/2576388">aftv.news/2576388</a>.</p>
          <h2>مميزات تطبيق انمي نوفا (Anime Nova) للهاتف والتلفاز الذكي</h2>
          <ul>
            <li>قسم الدونغهوا (الأنمي الصيني) الجديد بسيرفرات مخصصة سريعة (DX 1 / DX 2 / DX 3) وترجمة عربية واضحة.</li>
            <li>مكتبة الأنمي المدبلج للعربية (+193 عمل) وقسم كرتون مدبلج 2 لأحدث أعمال 2026، بالإضافة إلى سبيستون والأنيميشن.</li>
            <li>بث مباشر فائق السرعة وتنزيل مباشر لجميع الأقسام وسيرفرات HLS و MP4 مع حفظ الترجمة العربية للمشاهدة بدون إنترنت.</li>
            <li>مكتبة المانجا اليابانية والمانهوا الكورية الملونة المترجمة بالكامل مع قارئ عمودي ذكي وتحميل الفصول أوفلاين.</li>
            <li>دعم فائق الاستجابة لشاشات التلفاز الذكية Android TV والتحكم بالريموت (D-Pad) في جميع الأقسام.</li>
          </ul>
          <p><a href="${SITE_BASE}/Anime-Nova.apk">تحميل تطبيق انمي نوفا للهاتف (Anime-Nova.apk)</a> | <a href="${SITE_BASE}/nova.apk">تحميل نسخة التلفاز الذكي (nova.apk)</a></p>
          ${faqHtmlBlock}
          ${navFooter}
        </main>`;
      } else if (cleanPath === "/film") {
        title = SEO_DEFAULTS.film.title;
        desc = SEO_DEFAULTS.film.description;
        ogImage = FILM_OG_IMAGE;
        ogImageAlt = SEO_DEFAULTS.film.imageAlt;
        ogSiteName = "نوفا فيلم";
        rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
          <img src="${SITE_BASE}/nova-film-icon.png" alt="شعار تطبيق نوفا فيلم Nova Film الرسمي" width="256" height="256" style="display:block;width:128px;height:128px;border-radius:28px;margin-bottom:16px;" />
          <h1>تحميل تطبيق نوفا فيلم الرسمي للأندرويد والتلفاز الذكي (Nova Film APK v${FILM_VERSION})</h1>
          <p>حمّل <strong>تطبيق نوفا فيلم (Nova Film)</strong> الرسمي مجاناً لهواتف الأندرويد وشاشات Android TV وGoogle TV وFire TV عبر <strong>كود Downloader: ${FILM_DOWNLOADER_CODE}</strong>، وشاهد الأفلام والمسلسلات والدراما الكورية والتركية والعربية والأنيميشن بترجمة عربية.</p>
          <p><a href="${SITE_BASE}/nova-film.apk">تحميل تطبيق نوفا فيلم للهاتف والتلفاز (nova-film.apk)</a></p>
          <h2>ماذا تشاهد في نوفا فيلم؟</h2>
          <ul>
            <li>أفلام عالمية حديثة وكلاسيكية بجودات متعددة وترجمة عربية.</li>
            <li>دراما كورية وتركية وعربية ومصرية وخليجية مرتبة بالمواسم والحلقات.</li>
            <li>أفلام ومسلسلات أنيميشن للعائلة بترجمة عربية.</li>
          </ul>
          <h2>مميزات تطبيق نوفا فيلم (Nova Film)</h2>
          <ul>
            <li>سيرفرات متعددة لكل عمل وجودات حتى FHD وترجمة عربية للأفلام والدراما والأنيميشن.</li>
            <li>تنزيل الحلقات والأفلام للمشاهدة دون اتصال، وقوائم خاصة ومتابعة من حيث توقفت.</li>
            <li>واجهة مهيأة للهاتف وAndroid TV والتحكم الكامل بالريموت.</li>
            <li>حساب مستقل تماماً عن انمي نوفا، بقوائمك وتقدم مشاهدتك الخاصين بك.</li>
          </ul>
          <h2>طريقة تثبيت نوفا فيلم على الهاتف والتلفاز</h2>
          <p>على الهاتف: اضغط زر التحميل أعلاه، ثم افتح ملف nova-film.apk بعد اكتمال التنزيل واضغط تثبيت، واسمح بالتثبيت من المتصفح إن طلب الهاتف ذلك.</p>
          <p>على التلفاز: افتح تطبيق Downloader وأدخل الكود <strong>${FILM_DOWNLOADER_CODE}</strong> ثم ثبّت التطبيق وافتحه بالريموت.</p>
          ${filmFaqHtmlBlock}
          ${navFooter}
        </main>`;
      } else if (animeMatch) {
        const animeId = Number(animeMatch[1]);
        const meta = await resolveAnimeSeoMeta(animeId);
        if (!meta.titleAr && !meta.titleEn && meta.confirmedNotFound) {
          status = 404;
          robots = "noindex, nofollow";
          title = "الأنمي غير موجود (404) | انمي نوفا";
          desc = "عذراً، لم يتم العثور على هذا الأنمي في مكتبة أنمي نوفا.";
          rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
            <h1>الأنمي غير موجود (404)</h1>
            <p>لم نتمكن من العثور على العمل المطلوب في مكتبة أنمي نوفا.</p>
            ${navFooter}
          </main>`;
        } else if (!meta.titleAr && !meta.titleEn) {
          // Transient AniList timeout/rate-limit: stay 200 indexable with no-cache instead of poisoning with 404+noindex
          upstreamFallback = true;
          title = `مشاهدة وتحميل حلقات الأنمي مترجمة | انمي نوفا`;
          desc = `شاهد وحمّل جميع حلقات الأنمي مترجمة بالعربية بجودة FHD 1080p مجاناً وبدون إعلانات على موقع وتطبيق انمي نوفا Anime Nova.`;
          ogImage = `https://img.anili.st/media/${animeId}`;
          rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
            <h1>مشاهدة وتحميل الأنمي مترجم بالعربية على انمي نوفا</h1>
            <p>${escHtmlAttr(desc)}</p>
            <p>استمتع بمتابعة الحلقات بجودات متعددة وسيرفرات بث سريعة مع خيار التحميل المباشر والمشاهدة أوفلاين عبر تطبيق انمي نوفا للأندرويد والتلفاز الذكي.</p>
            ${navFooter}
          </main>`;
        } else {
          const mainTitle = meta.titleAr || meta.titleEn;
          const subTitle = meta.titleEn && meta.titleAr && meta.titleEn !== meta.titleAr ? ` (${meta.titleEn})` : "";
          animeName = `${mainTitle}${subTitle}`;
          animeGenres = meta.genres;
          animeEpisodes = meta.episodes;
          animeYear = meta.seasonYear;
          title = `مشاهدة أنمي ${mainTitle}${subTitle} مترجم | انمي نوفا`;
          desc = `شاهد وحمّل جميع حلقات أنمي ${mainTitle}${subTitle} مترجمة بالعربية بجودة FHD 1080p مجاناً وبدون إعلانات على موقع وتطبيق انمي نوفا Anime Nova.`;
          ogImage = `https://img.anili.st/media/${animeId}`;
          const metaFacts: string[] = [];
          if (meta.seasonYear) metaFacts.push(`<li>سنة الإصدار: ${meta.seasonYear}</li>`);
          if (meta.episodes) metaFacts.push(`<li>عدد الحلقات: ${meta.episodes} حلقة</li>`);
          if (meta.averageScore) metaFacts.push(`<li>التقييم العالمي: ${(meta.averageScore / 10).toFixed(1)} / 10</li>`);
          if (meta.genres.length > 0) metaFacts.push(`<li>التصنيفات: ${escHtmlAttr(meta.genres.join("، "))}</li>`);
          const fallbackSummary = `يُعد أنمي ${mainTitle}${subTitle} من الأعمال المميزة المتوفرة للمشاهدة والتحميل على منصة انمي نوفا (Anime Nova) بالترجمة العربية الكاملة وبجودات متعددة تصل إلى 1080p FHD بدون إعلانات، مع دعم المشاهدة المباشرة عبر المتصفح أو تطبيق الأندرويد وشاشات التلفاز الذكي.`;
          const synopsisHtml = `<section><h2>قصة ونبذة عن أنمي ${escHtmlAttr(mainTitle)}</h2><p>${escHtmlAttr(meta.description || fallbackSummary)}</p></section>`;
          const factsHtml = metaFacts.length > 0 ? `<ul>${metaFacts.join("")}</ul>` : "";
          rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
            <h1>مشاهدة وتحميل أنمي ${escHtmlAttr(mainTitle)}${escHtmlAttr(subTitle)} مترجم</h1>
            <p>${escHtmlAttr(desc)}</p>
            ${factsHtml}
            ${synopsisHtml}
            <p>استمتع بمتابعة جميع حلقات ${escHtmlAttr(mainTitle)} بجودات متعددة وسيرفرات سريعة مع خيار التحميل المباشر عبر <a href="${SITE_BASE}/app">تطبيق انمي نوفا للأندرويد والتلفاز الذكي</a>.</p>
            ${navFooter}
          </main>`;
        }
      } else if (mangaMatch) {
        const mangaMeta = await resolveMangaSeoMeta(mangaMatch[1]);
        if (mangaMeta?.title) {
          mangaName = mangaMeta.title;
          title = `قراءة مانجا ${mangaMeta.title} مترجمة بالعربية | انمي نوفا`;
          desc = mangaMeta.description || `اقرأ جميع فصول مانجا ومانهوا ${mangaMeta.title} مترجمة بالعربية مجاناً بجودة عالية عبر موقع وتطبيق انمي نوفا.`;
          if (mangaMeta.cover && /^https?:\/\//i.test(mangaMeta.cover)) {
            ogImage = mangaMeta.cover;
          }
          ogImageAlt = `${mangaMeta.title} — مانجا مترجمة على انمي نوفا`;
          rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
            <h1>قراءة مانجا ${escHtmlAttr(mangaMeta.title)} مترجمة بالعربية</h1>
            <p>${escHtmlAttr(desc)}</p>
            ${mangaMeta.chaptersCount > 0 ? `<p>عدد الفصول المتوفرة: ${mangaMeta.chaptersCount} فصل.</p>` : ""}
            ${navFooter}
          </main>`;
        } else {
          upstreamFallback = true;
          title = `قراءة المانجا والمانهوا المترجمة | انمي نوفا`;
          desc = `اقرأ أحدث فصول المانجا اليابانية والمانهوا الكورية الملونة مترجمة بالعربية مجاناً عبر موقع وتطبيق انمي نوفا.`;
          rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
            <h1>قراءة المانجا والمانهوا المترجمة على انمي نوفا</h1>
            <p>${escHtmlAttr(desc)}</p>
            ${navFooter}
          </main>`;
        }
      } else if (routeInfo.kind === "noindex_ok") {
        const subHeading = cleanPath.startsWith("/manga")
          ? "قراءة المانجا والمانهوا المترجمة | انمي نوفا"
          : cleanPath.startsWith("/dubbed") || cleanPath.startsWith("/aw-dubbed") || cleanPath.startsWith("/stardima")
            ? "مشاهدة الأعمال المدبلجة | انمي نوفا"
            : cleanPath.startsWith("/watch")
              ? "مشغل الحلقات | انمي نوفا"
              : cleanPath === "/search"
                ? "البحث في مكتبة انمي نوفا"
                : "انمي نوفا";
        title = subHeading;
        desc = "صفحة تفاعلية على منصة انمي نوفا لمتابعة الأنمي والمانجا والأعمال المدبلجة مجاناً.";
        rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
          <h1>${escHtmlAttr(subHeading)}</h1>
          <p>${escHtmlAttr(desc)}</p>
          <p><a href="${SITE_BASE}/">العودة إلى الرئيسية — انمي نوفا</a></p>
        </main>`;
      } else if (categoryPage) {
        title = categoryPage.title;
        desc = categoryPage.description;
        canonicalPathForHreflang = categoryPage.canonicalPath;
        canonicalUrl = categoryPage.canonicalUrl;
        const bulletsHtml = categoryPage.bullets.map((b) => `<li>${escHtmlAttr(b)}</li>`).join("");
        const featuredHtml = categoryPage.featuredLinks.length > 0
          ? `<section aria-label="روابط مميزة"><h2>استكشف المزيد في انمي نوفا</h2><ul>${categoryPage.featuredLinks
              .map((l) => `<li><a href="${SITE_BASE}${escHtmlAttr(l.href)}">${escHtmlAttr(l.label)}</a></li>`)
              .join("")}</ul></section>`
          : "";
        rootSeoHtml = `<main dir="rtl" style="max-width:960px;margin:0 auto;padding:24px;color:#f4f4f5;font-family:Cairo,sans-serif;">
          <h1>${escHtmlAttr(categoryPage.heading)}</h1>
          <p>${escHtmlAttr(categoryPage.lead)}</p>
          <h2>${escHtmlAttr(categoryPage.subheading)}</h2>
          <ul>${bulletsHtml}</ul>
          <p>${escHtmlAttr(categoryPage.extraParagraph)}</p>
          ${featuredHtml}
          ${navFooter}
        </main>`;
      }

      const safeTitle = escHtmlAttr(title);
      const safeDesc = escHtmlAttr(desc);
      const safeCanonical = escHtmlAttr(canonicalUrl);
      const safeOgImg = escHtmlAttr(ogImage);
      const safeOgImgAlt = escHtmlAttr(ogImageAlt || title);
      const safeRobots = escHtmlAttr(robots);
      const isNoIndex = status === 404 || robots.startsWith("noindex");
      const hreflangHtml =
        isNoIndex
          ? ""
          : buildHreflangTags(canonicalPathForHreflang, SITE_BASE)
              .map((h) => `<link data-rh="true" rel="alternate" hreflang="${h.hrefLang}" href="${escHtmlAttr(h.href)}" />`)
              .join("\n    ");

      let html = rawHtml
        .replace(/<title[^>]*>[\s\S]*?<\/title>/i, () => `<title data-rh="true">${safeTitle}</title>`)
        .replace(/<meta[^>]+name="description"[^>]*>/i, () => `<meta data-rh="true" name="description" content="${safeDesc}" />`)
        .replace(/<meta[^>]+name="robots"[^>]*>/i, () => `<meta data-rh="true" name="robots" content="${safeRobots}" />`)
        .replace(/<link[^>]+rel="alternate"[^>]+hreflang="[^"]+"[^>]*>\s*/gi, "")
        .replace(/<link[^>]+rel="canonical"[^>]*>/i, () =>
          isNoIndex
            ? ""
            : `<link data-rh="true" rel="canonical" href="${safeCanonical}" />\n    ${hreflangHtml}`
        )
        .replace(/<meta[^>]+property="og:site_name"[^>]*>/i, () => `<meta property="og:site_name" content="${escHtmlAttr(ogSiteName)}" />`)
        .replace(/<meta[^>]+property="og:title"[^>]*>/i, () => `<meta data-rh="true" property="og:title" content="${safeTitle}" />`)
        .replace(/<meta[^>]+property="og:description"[^>]*>/i, () => `<meta data-rh="true" property="og:description" content="${safeDesc}" />`)
        .replace(/<meta[^>]+property="og:url"[^>]*>/i, () => `<meta data-rh="true" property="og:url" content="${safeCanonical}" />`)
        .replace(/<meta[^>]+property="og:image"[^>]*>/i, () => `<meta data-rh="true" property="og:image" content="${safeOgImg}" />`)
        .replace(/<meta[^>]+property="og:image:alt"[^>]*>/i, () => `<meta data-rh="true" property="og:image:alt" content="${safeOgImgAlt}" />`)
        .replace(/<meta[^>]+name="twitter:title"[^>]*>/i, () => `<meta data-rh="true" name="twitter:title" content="${safeTitle}" />`)
        .replace(/<meta[^>]+name="twitter:description"[^>]*>/i, () => `<meta data-rh="true" name="twitter:description" content="${safeDesc}" />`)
        .replace(/<meta[^>]+name="twitter:image"[^>]*>/i, () => `<meta data-rh="true" name="twitter:image" content="${safeOgImg}" />`)
        .replace(/<meta[^>]+name="twitter:image:alt"[^>]*>/i, () => `<meta data-rh="true" name="twitter:image:alt" content="${safeOgImgAlt}" />`);

      if (status !== 404 && routeInfo.kind === "indexable") {
        const jsonLd = buildPageJsonLd({
          base: SITE_BASE,
          cleanPath,
          title,
          desc,
          ogImage,
          animeName,
          animeGenres,
          animeEpisodes,
          animeYear,
          mangaName,
        });
        const safeJsonLd = JSON.stringify(jsonLd).replace(/</g, "\\u003c");
        const ldScript = `<script type="application/ld+json">\n${safeJsonLd}\n    </script>`;
        html = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/i, () => ldScript);
      } else {
        html = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/i, "");
      }

      if (rootSeoHtml) {
        html = html.replace(/<div id="root">[\s\S]*?<\/main>\s*<\/div>/i, () => `<div id="root">${rootSeoHtml}</div>`);
      }

      const cacheControl =
        status === 200 && routeInfo.kind === "indexable" && !upstreamFallback
          ? "public, max-age=300, stale-while-revalidate=600"
          : "no-cache, no-store, must-revalidate";

      return { status, html, robots, cacheControl };
    } catch {
      return null;
    }
  };

  // Smart redirect for /watch/:id?ep=N (fixes legacy / Telegram direct links so Watch opens the exact episode & title!)
  const watchMetaCache = new Map<number, { romaji: string; english: string; cover: string; at: number }>();
  app.get("/watch/:id", async (req, res, next) => {
    const id = parseInt(String(req.params.id || ""), 10);
    if (!Number.isFinite(id) || id <= 0) return next();
    const ep = Math.max(1, parseInt(String(req.query.ep || "1"), 10) || 1);
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query || {})) {
      if (typeof v === "string" && v.trim()) params.set(k, v);
    }
    params.set("anime", String(id));
    params.set("anilistId", String(id));
    params.set("ep", String(ep));
    if (!params.get("totalEps")) params.set("totalEps", String(ep));
    params.set("fromLatest", "1");

    if (!params.get("title") || !params.get("english")) {
      let meta = watchMetaCache.get(id);
      if (!meta || Date.now() - meta.at > 6 * 3600_000) {
        try {
          const r = await fetch("https://graphql.anilist.co", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              query: "query($id:Int){Media(id:$id,type:ANIME){title{romaji english}coverImage{large}}}",
              variables: { id },
            }),
            signal: AbortSignal.timeout(3_500),
          });
          if (r.ok) {
            const j: any = await r.json();
            const m = j?.data?.Media;
            if (m) {
              meta = {
                romaji: String(m.title?.romaji || m.title?.english || "").trim(),
                english: String(m.title?.english || m.title?.romaji || "").trim(),
                cover: String(m.coverImage?.large || "").trim(),
                at: Date.now(),
              };
              watchMetaCache.set(id, meta);
            }
          }
        } catch {}
      }
      if (meta) {
        if (!params.get("title") && (meta.romaji || meta.english)) params.set("title", meta.romaji || meta.english);
        if (!params.get("english") && meta.english) params.set("english", meta.english);
        if (!params.get("cover") && meta.cover) params.set("cover", meta.cover);
      }
    }

    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.redirect(302, `/watch?${params.toString()}`);
  });

  // Keep brand favicons & app icons revalidatable so search crawlers pick up updates quickly
  app.use((req, res, next) => {
    if (/^\/(favicon\.ico|favicon-48x48\.png|icon-192\.png|icon-512\.png|apple-touch-icon\.png)$/.test(req.path)) {
      res.setHeader("Cache-Control", "public, max-age=86400");
    }
    next();
  });

  // Permanent 301 canonical redirects for alias routes so crawlers never see duplicate alternate pages
  app.get("/index.html", (_req, res) => {
    res.redirect(301, "/");
  });
  app.get("/aw-dubbed", (req, res) => {
    const tab = String(req.query.tab || "").toLowerCase();
    if (tab === "cartoon") return res.redirect(301, "/cartoon");
    if (tab === "spacetoon") return res.redirect(301, "/spacetoon");
    if (tab === "animation") return res.redirect(301, "/animation");
    res.redirect(301, "/dubbed");
  });
  app.use("/admin-control.html", (_req, res, next) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });
  // Serve static files except index.html so HTML routes go through renderSeoHtml
  app.use(express.static(frontendDist, { maxAge: "7d", etag: true, index: false }));

  app.get("/{*path}", async (req, res) => {
    // Canonical 301 redirect for trailing slashes on HTML pages (e.g. /app/ -> /app)
    if (needsTrailingSlashRedirect(req.path)) {
      const targetPath = req.path.replace(/\/+$/, "") || "/";
      const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      res.redirect(301, `${targetPath}${qs}`);
      return;
    }

    const rendered = await renderSeoHtml(req.path || "/");
    if (rendered) {
      res.setHeader("Cache-Control", rendered.cacheControl);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (rendered.robots.startsWith("noindex")) {
        res.setHeader("X-Robots-Tag", rendered.robots);
      }
      res.status(rendered.status).send(rendered.html);
      return;
    }
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(frontendDist, "index.html"));
  });

  // ── Global error handler → يُرسل أخطاء 500 لـ Telegram ─────────────────
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const msg = err?.message || String(err);
    logger.error({ err }, "Unhandled server error");

    // CORS/rate-limit/client errors must not page the administrator. Also
    // coalesce identical failures so a broken upstream cannot flood Telegram.
    const status = Number(err?.status || err?.statusCode || 500);
    if (status >= 500) {
      const escaped = msg.slice(0, 300)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      const alertKey = msg.slice(0, 300);
      const now = Date.now();
      const previous = (app as any).__lastTelegramError as { key: string; ts: number } | undefined;
      if (!previous || previous.key !== alertKey || now - previous.ts > 10 * 60_000) {
        (app as any).__lastTelegramError = { key: alertKey, ts: now };
        sendAdminAlert(
          `⚠️ <b>خطأ في الخادم</b>\n\n<code>${escaped}</code>`
        ).catch(() => {});
      }
    }

    if (!res.headersSent) {
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: status >= 500 ? "Internal server error" : msg });
    }
  });

  return app;
}
