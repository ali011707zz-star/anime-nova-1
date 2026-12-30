import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router, type Request, type Response } from "express";
import { checkAppSecret, checkRateLimit, getClientIp } from "../lib/security.js";
import { isWebAdmin } from "./webAdmin.js";

const execFileAsync = promisify(execFile);
const MAX_APK_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB hard cap

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = Router();

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".json": "application/json",
  ".js": "application/javascript",
  ".hbc": "application/javascript",
  ".bundle": "application/javascript",
};

function resolveOtaDistDir(): string {
  const candidates = [
    path.resolve(__dirname, "../../../nova-mobile/ota-dist"),
    path.resolve(process.cwd(), "artifacts/nova-mobile/ota-dist"),
    "/opt/anime-nova/artifacts/nova-mobile/ota-dist",
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0];
}

let cachedManifest: { mtimeMs: number; data: any } | null = null;

function loadOtaManifest(): any | null {
  const otaDir = resolveOtaDistDir();
  const manifestPath = path.join(otaDir, "ota-manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const stat = fs.statSync(manifestPath);
    if (cachedManifest && cachedManifest.mtimeMs === stat.mtimeMs) {
      return cachedManifest.data;
    }
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    cachedManifest = { mtimeMs: stat.mtimeMs, data: parsed };
    return parsed;
  } catch {
    return null;
  }
}

function getPublicBaseUrl(req: Request): string {
  const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (reqHost === "anime-nova.top" || reqHost === "animenovaa.duckdns.org") {
    return `https://${reqHost}`;
  }
  const configuredHost = (process.env.APP_DOMAIN || "anime-nova.top")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
  return `https://${configuredHost || "anime-nova.top"}`;
}

const OTA_MANIFEST_VARY =
  "expo-platform, expo-runtime-version, expo-current-update-id, expo-embedded-update-id";

function sendNoUpdateAvailable(res: Response): void {
  res.removeHeader("ETag");
  res
    .status(204)
    .set({
      "expo-protocol-version": "1",
      "expo-sfv-version": "0",
      "cache-control": "no-store, no-cache, must-revalidate, private",
      "pragma": "no-cache",
      "vary": OTA_MANIFEST_VARY,
    })
    .end();
}

router.get("/status", (_req: Request, res: Response) => {
  const manifest = loadOtaManifest();
  if (!manifest) {
    res.json({ enabled: true, activeUpdate: false });
    return;
  }
  res.json({
    enabled: true,
    activeUpdate: true,
    id: manifest.id,
    createdAt: manifest.createdAt,
    runtimeVersion: manifest.runtimeVersion,
    assetsCount: Array.isArray(manifest.assets) ? manifest.assets.length : 0,
  });
});

router.get("/manifest", (req: Request, res: Response) => {
  const platformHeader = req.headers["expo-platform"] || req.query.platform || "android";
  const platform = String(Array.isArray(platformHeader) ? platformHeader[0] : platformHeader).toLowerCase();
  if (platform !== "android") {
    sendNoUpdateAvailable(res);
    return;
  }

  const rawManifest = loadOtaManifest();
  if (!rawManifest || !rawManifest.id || !rawManifest.launchAsset) {
    sendNoUpdateAvailable(res);
    return;
  }

  const runtimeHeader = req.headers["expo-runtime-version"] || req.query.runtimeVersion || "";
  const requestedRuntime = String(Array.isArray(runtimeHeader) ? runtimeHeader[0] : runtimeHeader).trim();
  if (requestedRuntime && requestedRuntime !== String(rawManifest.runtimeVersion)) {
    sendNoUpdateAvailable(res);
    return;
  }

  const currentIdHeader = req.headers["expo-current-update-id"] || "";
  const currentUpdateId = String(Array.isArray(currentIdHeader) ? currentIdHeader[0] : currentIdHeader).trim().toLowerCase();
  const embeddedIdHeader = req.headers["expo-embedded-update-id"] || "";
  const embeddedUpdateId = String(Array.isArray(embeddedIdHeader) ? embeddedIdHeader[0] : embeddedIdHeader).trim().toLowerCase();
  const targetUpdateId = String(rawManifest.id).trim().toLowerCase();

  if (currentUpdateId && currentUpdateId === targetUpdateId) {
    sendNoUpdateAvailable(res);
    return;
  }
  if (!currentUpdateId && embeddedUpdateId && embeddedUpdateId === targetUpdateId) {
    sendNoUpdateAvailable(res);
    return;
  }

  const baseUrl = getPublicBaseUrl(req);
  const responseManifest = {
    id: rawManifest.id,
    createdAt: rawManifest.createdAt,
    runtimeVersion: rawManifest.runtimeVersion,
    launchAsset: {
      hash: rawManifest.launchAsset.hash,
      key: rawManifest.launchAsset.key,
      fileExtension: rawManifest.launchAsset.fileExtension || ".bundle",
      contentType: rawManifest.launchAsset.contentType || "application/javascript",
      url: `${baseUrl}/api/ota/assets/${rawManifest.launchAsset.relativePath}`,
    },
    assets: (Array.isArray(rawManifest.assets) ? rawManifest.assets : []).map((asset: any) => ({
      hash: asset.hash,
      key: asset.key,
      fileExtension: asset.fileExtension,
      contentType: asset.contentType,
      url: `${baseUrl}/api/ota/assets/${asset.relativePath}`,
    })),
    metadata: rawManifest.metadata || {},
    extra: rawManifest.extra || {},
  };

  // Never emit Express weak ETag / 304 Not Modified on /api/ota/manifest:
  // Expo Updates Protocol v1 expects 200 (manifest) or 204 (up-to-date).
  const body = JSON.stringify(responseManifest);
  res.removeHeader("ETag");
  res
    .status(200)
    .set({
      "expo-protocol-version": "1",
      "expo-sfv-version": "0",
      "cache-control": "no-store, no-cache, must-revalidate, private",
      "pragma": "no-cache",
      "vary": OTA_MANIFEST_VARY,
      "content-type": "application/expo+json; charset=utf-8",
      "content-length": String(Buffer.byteLength(body, "utf8")),
    })
    .end(body);
});

router.use("/assets", (req: Request, res: Response, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    next();
    return;
  }
  const otaDir = path.resolve(resolveOtaDistDir());
  let relPath = "";
  try {
    relPath = decodeURIComponent(req.path || "").replace(/^\/+/, "");
  } catch {
    res.status(400).json({ error: "Invalid asset path" });
    return;
  }
  if (!relPath || relPath.includes("..") || relPath.includes("\0")) {
    res.status(400).json({ error: "Invalid asset path" });
    return;
  }
  const absPath = path.resolve(otaDir, relPath);
  if (!absPath.startsWith(otaDir + path.sep) || !fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
    res.status(404).json({ error: "Asset not found" });
    return;
  }
  const ext = path.extname(absPath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || "application/octet-stream";
  res.set({
    "content-type": contentType,
    "cache-control": "public, max-age=31536000, immutable",
  });
  fs.createReadStream(absPath).pipe(res);
});

const OFFICIAL_CERT_SHA256 = "16bc22491be7c87c964fdab6403331c5743a108b7113ac7da77301f5e602b39d";

router.post("/upload-apk", (req: Request, res: Response) => {
  const secretHeader = (req.headers["x-ota-secret"] || req.headers["x-admin-secret"]) as string | undefined;
  if (!isWebAdmin(req) && !checkAppSecret(secretHeader)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const ip = getClientIp(req);
  if (!checkRateLimit(`ota-upload:${ip}`, 5, 60 * 60_000)) {
    res.status(429).json({ error: "Too many APK uploads" });
    return;
  }

  const contentLength = Number(req.headers["content-length"] || 0);
  if (contentLength > MAX_APK_UPLOAD_BYTES) {
    res.status(413).json({ error: "APK exceeds maximum allowed size" });
    return;
  }

  const tmpPath = `/tmp/incoming-release-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.apk`;
  const writeStream = fs.createWriteStream(tmpPath);
  let aborted = false;
  let receivedBytes = 0;

  const cleanup = () => {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  };

  req.on("data", (chunk: Buffer) => {
    receivedBytes += chunk.length;
    if (receivedBytes > MAX_APK_UPLOAD_BYTES && !aborted) {
      aborted = true;
      req.unpipe(writeStream);
      writeStream.destroy();
      cleanup();
      if (!res.headersSent) {
        res.status(413).json({ error: "APK exceeds maximum allowed size" });
      }
    }
  });

  req.on("aborted", () => {
    aborted = true;
    writeStream.destroy();
    cleanup();
  });

  writeStream.on("error", () => {
    cleanup();
    if (!res.headersSent) {
      res.status(500).json({ error: "Write stream error" });
    }
  });

  writeStream.on("finish", () => {
    if (aborted) {
      cleanup();
      return;
    }
    void (async () => {
      try {
        const stat = fs.statSync(tmpPath);
        if (stat.size < 15 * 1024 * 1024 || stat.size > MAX_APK_UPLOAD_BYTES) {
          cleanup();
          res.status(400).json({ error: "Invalid APK size", size: stat.size });
          return;
        }

        const { stdout: certOut } = await execFileAsync("/usr/bin/apksigner", ["verify", "--print-certs", tmpPath], {
          encoding: "utf8",
          timeout: 20000,
        });
        if (!certOut.toLowerCase().includes(OFFICIAL_CERT_SHA256)) {
          cleanup();
          res.status(403).json({ error: "APK signature digest mismatch" });
          return;
        }

        const { stdout: badging } = await execFileAsync("/usr/bin/aapt", ["dump", "badging", tmpPath], {
          encoding: "utf8",
          timeout: 20000,
          maxBuffer: 10 * 1024 * 1024,
        });
        const pkgLine = badging.split("\n")[0] || "";
        const nameMatch = pkgLine.match(/name='([^']+)'/);
        const codeMatch = pkgLine.match(/versionCode='([^']+)'/);
        const verMatch = pkgLine.match(/versionName='([^']+)'/);
        const pkgName = nameMatch ? nameMatch[1] : "";
        const versionCode = codeMatch ? Number(codeMatch[1]) : 0;
        const versionName = verMatch ? verMatch[1] : "";

        // Prevent downgrade: reject APKs older than currently published APK
        let minAllowedCode = 11;
        const publishedApk = "/opt/anime-nova/public/nova.apk";
        if (fs.existsSync(publishedApk)) {
          try {
            const { stdout: curBadging } = await execFileAsync("/usr/bin/aapt", ["dump", "badging", publishedApk], {
              encoding: "utf8",
              timeout: 15000,
              maxBuffer: 10 * 1024 * 1024,
            });
            const curMatch = (curBadging.split("\n")[0] || "").match(/versionCode='([^']+)'/);
            const curCode = curMatch ? Number(curMatch[1]) : 0;
            if (curCode > minAllowedCode) minAllowedCode = curCode;
          } catch {}
        }

        if (pkgName !== "com.nova.anime" || versionCode < minAllowedCode) {
          cleanup();
          res.status(400).json({ error: "Unexpected package or versionCode", pkgName, versionCode, versionName });
          return;
        }

        const targetDirs = [
          "/opt/anime-nova/public",
          "/opt/anime-nova/artifacts/anime-scraper/public",
          "/opt/anime-nova/artifacts/anime-scraper/dist/public",
        ];
        const fileNames = [
          "Anime Nova.apk",
          "Anime-Nova.apk",
          "nova.apk",
          "Anime-Nova-TV.apk",
        ];
        for (const dir of targetDirs) {
          fs.mkdirSync(dir, { recursive: true });
          for (const name of fileNames) {
            const dest = path.join(dir, name);
            const tmpDest = `${dest}.tmp-${Date.now()}`;
            fs.copyFileSync(tmpPath, tmpDest);
            fs.chmodSync(tmpDest, 0o644);
            fs.renameSync(tmpDest, dest);
          }
        }
        cleanup();
        res.json({
          ok: true,
          pkgName,
          versionName,
          versionCode,
          sizeBytes: stat.size,
        });
      } catch {
        cleanup();
        if (!res.headersSent) {
          res.status(500).json({ error: "Verification or install failed" });
        }
      }
    })();
  });

  req.pipe(writeStream);
});

export default router;
