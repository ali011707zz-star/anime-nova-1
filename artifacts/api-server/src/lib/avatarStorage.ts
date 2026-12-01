import crypto from "crypto";
import fs from "fs";
import path from "path";

export const AVATAR_STORAGE_DIR = process.env.NOVA_AVATAR_DIR || "/opt/nova-data/avatars";

const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const SAFE_FILENAME_RE = /^[a-f0-9]{16,40}\.(?:jpg|png|webp|gif)$/i;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB cap

try {
  fs.mkdirSync(AVATAR_STORAGE_DIR, { recursive: true });
} catch {}

function getPublicDomain(): string {
  const configured = (process.env.APP_DOMAIN || "animenovaa.duckdns.org")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
  return `https://${configured || "animenovaa.duckdns.org"}`;
}

/**
 * If `raw` is a `data:image/...;base64,...` string, writes the image atomically to
 * persistent VPS disk storage (/opt/nova-data/avatars/<sha1>.<ext>) and returns
 * a compact public HTTPS URL (~75 bytes instead of ~125 KB in Supabase).
 * Non-data URLs (normal https://... links) are returned unchanged.
 */
export function persistAvatarToDiskIfDataUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match = trimmed.match(DATA_URL_RE);
  if (!match) return trimmed;

  const mimeSub = match[1].toLowerCase();
  const ext = mimeSub === "jpeg" ? "jpg" : mimeSub;
  const b64 = match[2].replace(/\s+/g, "");
  const buf = Buffer.from(b64, "base64");
  if (buf.length < 32 || buf.length > MAX_AVATAR_BYTES) {
    return trimmed;
  }

  const hash = crypto.createHash("sha1").update(buf).digest("hex");
  const filename = `${hash}.${ext}`;
  const targetPath = path.join(AVATAR_STORAGE_DIR, filename);

  try {
    fs.mkdirSync(AVATAR_STORAGE_DIR, { recursive: true });
    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size === 0) {
      const tmpPath = `${targetPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, targetPath);
    }
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 0) {
      return `${getPublicDomain()}/api/avatars/${filename}`;
    }
  } catch (err) {
    console.error("[avatarStorage] Failed to persist avatar to disk:", err);
  }
  return trimmed;
}

export function resolveSafeAvatarFilePath(filename: string): { filePath: string; contentType: string } | null {
  const clean = String(filename || "").trim();
  if (!SAFE_FILENAME_RE.test(clean)) return null;
  const abs = path.resolve(AVATAR_STORAGE_DIR, clean);
  const root = path.resolve(AVATAR_STORAGE_DIR) + path.sep;
  if (!abs.startsWith(root) || !fs.existsSync(abs)) return null;
  const ext = path.extname(clean).toLowerCase();
  const contentType =
    ext === ".png"
      ? "image/png"
      : ext === ".webp"
        ? "image/webp"
        : ext === ".gif"
          ? "image/gif"
          : "image/jpeg";
  return { filePath: abs, contentType };
}
