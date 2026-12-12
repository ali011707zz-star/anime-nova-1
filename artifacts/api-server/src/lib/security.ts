import {
  createHmac,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "crypto";
import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";

export const MOBILE_CLIENT_ID = "nova-anime-mobile-v1";
export const MOBILE_PACKAGE_NAME = "com.nova.anime";
export const NOVA2_CLIENT_ID = "nova2-android";
export const NOVA2_PACKAGE_NAME = "com.nova.anime.nova2";
export const DEFAULT_MIN_MOBILE_VERSION = "1.0.12";
export const TEST_EXEMPT_MOBILE_VERSION = "1.0.11";
export const MIN_CERT_ENFORCED_VERSION = "1.0.12";
export const OFFICIAL_ANDROID_CERT_SHA256 =
  "16bc22491be7c87c964fdab6403331c5743a108b7113ac7da77301f5e602b39d";
export const DEFAULT_MIN_NOVA2_VERSION = "0.1.0";
export const NOVA_FILM_CLIENT_ID = "nova-film-mobile-v1";
export const NOVA_FILM_PACKAGE_NAME = "com.nova.film";
export const DEFAULT_MIN_NOVA_FILM_VERSION = "1.1.0";
export const LATEST_NOVA_FILM_VERSION = "1.1.0";

function isPrivateIpv4(host: string): boolean {
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && b >= 18 && b <= 19) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 88) ||
    (a === 198 && b === 51) ||
    (a === 203 && b === 0) ||
    a >= 240
  );
}

/** Reject proxy targets that point back at this host or an internal network. */
export function isSafeExternalUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "::1" ||
    host === "metadata.google.internal"
  ) {
    return false;
  }

  if (isIP(host) && isPrivateIpAddress(host)) return false;
  return true;
}


/** True for any non-public IP literal (v4/v6, incl. v4-mapped v6). */
export function isPrivateIpAddress(raw: string): boolean {
  const host = String(raw || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const v = isIP(host);
  if (v === 4) return isPrivateIpv4(host);
  if (v !== 6) return true;
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice(7);
    if (isIP(mapped) === 4) return isPrivateIpv4(mapped);
    const parts = mapped.split(":");
    if (parts.length === 2) {
      const hi = parseInt(parts[0], 16); const lo = parseInt(parts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
      }
    }
    return true;
  }
  // Expand to 8 groups for prefix checks.
  const halves = host.split("::");
  let groups: string[] = [];
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  } else {
    groups = host.split(":");
  }
  const g = groups.map((x) => parseInt(x || "0", 16));
  if (g.length !== 8 || g.some((n) => !Number.isFinite(n))) return true;
  if (g.every((n) => n === 0)) return true; // ::
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100) return true; // 100::/64 discard (first group 0100)
  if ((g[0] & 0xe000) !== 0x2000) return true; // only global unicast 2000::/3
  return false;
}

const _dnsSafeCache = new Map<string, { ok: boolean; exp: number }>();
/**
 * isSafeExternalUrl + DNS resolution: rejects hostnames resolving (even
 * partly) to private/reserved/metadata addresses. Fail-closed on DNS error.
 * Note: a TOCTOU DNS-rebinding window remains between check and connect;
 * the short cache keeps it narrow and every redirect hop is re-checked.
 */
export async function isSafeExternalUrlResolved(raw: string): Promise<boolean> {
  if (!isSafeExternalUrl(raw)) return false;
  let host = "";
  try { host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, ""); } catch { return false; }
  if (isIP(host)) return !isPrivateIpAddress(host);
  const now = Date.now();
  const hit = _dnsSafeCache.get(host);
  if (hit && hit.exp > now) return hit.ok;
  let ok = false;
  try {
    const rows = await dnsLookup(host, { all: true, verbatim: true });
    ok = rows.length > 0 && rows.every((r) => !isPrivateIpAddress(r.address));
  } catch { ok = false; }
  if (_dnsSafeCache.size > 4096) _dnsSafeCache.clear();
  _dnsSafeCache.set(host, { ok, exp: now + 60_000 });
  return ok;
}

/**
 * fetch() for user/provider-supplied external URLs: validates the initial
 * URL and every redirect hop (DNS included) before connecting, follows at
 * most 5 redirects manually, and drops credential headers cross-origin.
 */
export async function fetchExternalSafely(
  rawUrl: string,
  init: RequestInit = {},
  maxRedirects = 5,
): Promise<Response> {
  let current = rawUrl;
  let method = String(init.method || "GET").toUpperCase();
  let body = init.body;
  const headers = new Headers(init.headers || {});
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!(await isSafeExternalUrlResolved(current))) {
      throw new Error("unsafe external url");
    }
    const res = await fetch(current, { ...init, method, body, headers, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(res.status)) return res;
    const loc = res.headers.get("location");
    if (!loc || hop === maxRedirects) return res;
    const next = new URL(loc, current);
    try { await res.body?.cancel(); } catch {}
    if (next.origin !== new URL(current).origin) {
      headers.delete("authorization"); headers.delete("cookie");
      headers.delete("x-relay-secret"); headers.delete("x-app-secret");
    }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET"; body = undefined; headers.delete("content-type"); headers.delete("content-length");
    }
    current = next.toString();
  }
  throw new Error("too many redirects");
}

/** Direct loopback TCP request that did not pass through the reverse proxy. */
export function isDirectLoopbackRequest(req: {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}): boolean {
  if (req.headers["x-forwarded-for"]) return false;
  const remote = (req.socket?.remoteAddress || "").trim();
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

// ── Transitional media grace ────────────────────────────────────────────────
// Native players / <Image> / plain-fetch watch-src in shipped clients send no
// token on proxy URLs. When a client IP recently proved itself (anon-token
// issuance or a valid token on any API call), plain proxy/watch-src requests
// from that IP are accepted for a short window. This is abuse friction of
// the same strength as the freely-issued anon token, NOT identity proof;
// probe/relay/dl/directSegs never accept grace.
const _authIpGrace = new Map<string, number>();
const AUTH_IP_GRACE_MS = 30 * 60_000;
export function noteAuthenticatedClientIp(ip: string): void {
  const key = String(ip || "").trim();
  if (!key || key === "unknown") return;
  if (_authIpGrace.size > 20000) {
    const now = Date.now();
    for (const [k, exp] of _authIpGrace) if (exp <= now) _authIpGrace.delete(k);
  }
  _authIpGrace.set(key, Date.now() + AUTH_IP_GRACE_MS);
}
export function hasRecentAuthenticatedClientIp(ip: string): boolean {
  const exp = _authIpGrace.get(String(ip || "").trim());
  return Boolean(exp && exp > Date.now());
}

/** Extract client IP safely using Express trust-proxy resolution (not spoofable XFF first entry). */
export function getClientIp(req: { ip?: string; socket?: { remoteAddress?: string } }): string {
  const ip = (req.ip || req.socket?.remoteAddress || "unknown").trim();
  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

/**
 * Only trust x-internal: 1 when the TCP connection came directly from localhost
 * without passing through Nginx (no X-Forwarded-For header).
 */
export function isTrustedInternalRequest(req: {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}): boolean {
  if (req.headers["x-internal"] !== "1") return false;
  if (req.headers["x-forwarded-for"]) return false;
  const remote = (req.socket?.remoteAddress || "").trim();
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

/** Validate profile avatar custom image (safe raster data URI or external https URL). */
export function isSafeImageDataUrl(raw: string): boolean {
  const v = raw.trim();
  if (!v) return false;
  if (v.startsWith("data:")) {
    if (v.length > 750_000) return false;
    return /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/i.test(v);
  }
  if (v.length > 2048) return false;
  return v.startsWith("https://") && isSafeExternalUrl(v);
}

/** Validate optional announcement link (relative path or safe https URL). */
export function isSafeAnnouncementLink(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === "") return true;
  if (typeof raw !== "string") return false;
  const v = raw.trim();
  if (!v) return true;
  if (v.startsWith("/") && !v.startsWith("//")) return v.length <= 512;
  return v.startsWith("https://") && v.length <= 1024 && isSafeExternalUrl(v);
}

// ── مفتاح السر (APP_SECRET env var) ──────────────────────────────────────────
// لا يوجد fallback ثابت في الإنتاج. أي fallback ثابت يمكن استخراجه من الكود
// واستخدامه لتوقيع توكنات وروابط بروكسي مزورة.
const DEFAULT_SECRET = "anime-nova-default-change-me-aabbccdd";
let devSecret: Buffer | null = null;

function getSecret(): Buffer {
  const raw = process.env.APP_SECRET?.trim();
  if (!raw || raw === DEFAULT_SECRET) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("[security] APP_SECRET must be configured in production");
    }
    // التطوير المحلي لا يحتاج سراً ثابتاً، ولا ينبغي أن نضع واحداً في المصدر.
    devSecret ??= randomBytes(32);
    return devSecret;
  }
  return Buffer.from(raw.padEnd(32, "0").slice(0, 32));
}

/** Fail closed before serving requests when the production signing key is missing. */
export function assertSecurityConfig(): void {
  const raw = process.env.APP_SECRET?.trim();
  if (
    process.env.NODE_ENV === "production" &&
    (!raw || raw === DEFAULT_SECRET || raw.length < 32)
  ) {
    throw new Error(
      "[security] APP_SECRET is missing or too short; refusing to start in production",
    );
  }
}

function versionParts(value: string): number[] {
  return value
    .trim()
    .replace(/^v/i, "")
    .split(".")
    .map(part => Number.parseInt(part, 10))
    .map(part => (Number.isFinite(part) && part >= 0 ? part : 0));
}

function versionAtLeast(current: string, minimum: string): boolean {
  const a = versionParts(current);
  const b = versionParts(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const currentPart = a[i] ?? 0;
    const minimumPart = b[i] ?? 0;
    if (currentPart !== minimumPart) return currentPart > minimumPart;
  }
  return true;
}

export type MobileAppCheck =
  | { ok: true }
  | { ok: false; code: "INVALID_CLIENT" | "INVALID_PACKAGE" | "APP_UPDATE_REQUIRED" | "APK_TAMPERED" };

function normalizeCertFingerprint(raw: string): string {
  return String(raw || "").trim().toLowerCase().replace(/[^a-f0-9]/g, "");
}

function getAllowedCertFingerprints(): Set<string> {
  const extra = String(process.env.OFFICIAL_ANDROID_CERT_SHA256 || "")
    .split(",")
    .map(normalizeCertFingerprint)
    .filter((v) => v.length === 64);
  return new Set([OFFICIAL_ANDROID_CERT_SHA256, ...extra]);
}

/** Detect outdated mobile User-Agent headers even when X-Nova-Client is omitted (e.g. Image/Player fetches). */
function getBlockedFilmVersions(): Set<string> {
  return new Set(
    String(process.env.NOVA_FILM_BLOCKED_VERSIONS || "")
      .split(",")
      .map((v) => v.trim().replace(/^v/i, ""))
      .filter(Boolean),
  );
}

export function isOutdatedMobileUserAgent(
  userAgent: string | string[] | undefined,
  minimum = process.env.NOVA_MIN_MOBILE_VERSION?.trim() || DEFAULT_MIN_MOBILE_VERSION,
): boolean {
  const ua = Array.isArray(userAgent) ? userAgent[0] ?? "" : userAgent ?? "";
  const filmMatch = String(ua).match(/NovaFilm\/([0-9]+(?:\.[0-9]+)*)/i);
  if (filmMatch) {
    const filmVer = filmMatch[1].trim().replace(/^v/i, "");
    const filmMin = process.env.NOVA_FILM_MIN_VERSION?.trim() || DEFAULT_MIN_NOVA_FILM_VERSION;
    if (getBlockedFilmVersions().has(filmVer)) return true;
    return !versionAtLeast(filmVer, filmMin);
  }
  const match = String(ua).match(/NovaAnime\/([0-9]+(?:\.[0-9]+)*)/i);
  if (!match) return false;
  return !versionAtLeast(match[1], minimum);
}

/** Validate the release identity & APK signing integrity sent by the official mobile client. */
export function validateMobileAppIdentity(
  headers: Record<string, string | string[] | undefined>,
): MobileAppCheck {
  const header = (name: string): string => {
    const value = headers[name];
    return Array.isArray(value) ? value[0] ?? "" : value ?? "";
  };
  const clientId = header("x-nova-client");
  const packageName = header("x-nova-package");
  const version = header("x-nova-version");
  const tamperFlag = header("x-nova-tamper").trim();
  const certHeader = normalizeCertFingerprint(header("x-nova-cert"));

  const isLegacyMobile =
    clientId === MOBILE_CLIENT_ID && packageName === MOBILE_PACKAGE_NAME;
  const isNova2 =
    clientId === NOVA2_CLIENT_ID && packageName === NOVA2_PACKAGE_NAME;
  const isNovaFilm =
    clientId === NOVA_FILM_CLIENT_ID && packageName === NOVA_FILM_PACKAGE_NAME;
  if (!isLegacyMobile && !isNova2 && !isNovaFilm) {
    if (
      clientId !== MOBILE_CLIENT_ID &&
      clientId !== NOVA2_CLIENT_ID &&
      clientId !== NOVA_FILM_CLIENT_ID
    ) {
      return { ok: false, code: "INVALID_CLIENT" };
    }
    return { ok: false, code: "INVALID_PACKAGE" };
  }

  if (isNovaFilm) {
    const normalizedFilmVer = version.trim().replace(/^v/i, "");
    const filmMin = process.env.NOVA_FILM_MIN_VERSION?.trim() || DEFAULT_MIN_NOVA_FILM_VERSION;
    const filmLatest = process.env.NOVA_FILM_LATEST_VERSION?.trim() || LATEST_NOVA_FILM_VERSION;
    if (
      !normalizedFilmVer ||
      getBlockedFilmVersions().has(normalizedFilmVer) ||
      !versionAtLeast(normalizedFilmVer, filmMin)
    ) {
      return { ok: false, code: "APP_UPDATE_REQUIRED" };
    }
    // Tamper flag is always rejected, including on the latest release.
    // A wrong signing cert is rejected whenever one is sent. A missing cert
    // is still allowed until the OTA/APK that sends X-Nova-Cert has spread;
    // then set NOVA_FILM_REQUIRE_CERT=1 to reject missing certs too.
    void filmLatest;
    if (tamperFlag === "1" || tamperFlag === "true") {
      return { ok: false, code: "APK_TAMPERED" };
    }
    const allowedCerts = getAllowedCertFingerprints();
    if (certHeader && !allowedCerts.has(certHeader)) {
      return { ok: false, code: "APK_TAMPERED" };
    }
    if (process.env.NOVA_FILM_REQUIRE_CERT === "1" && !certHeader) {
      return { ok: false, code: "APK_TAMPERED" };
    }
    return { ok: true };
  }

  if (tamperFlag === "1" || tamperFlag === "true") {
    return { ok: false, code: "APK_TAMPERED" };
  }
  const minimum = isNova2
    ? process.env.NOVA2_MIN_VERSION?.trim() || DEFAULT_MIN_NOVA2_VERSION
    : process.env.NOVA_MIN_MOBILE_VERSION?.trim() || DEFAULT_MIN_MOBILE_VERSION;
  if (!versionAtLeast(version, minimum)) {
    return { ok: false, code: "APP_UPDATE_REQUIRED" };
  }

  if (isNova2) {
    const allowedCerts = getAllowedCertFingerprints();
    if (certHeader && !allowedCerts.has(certHeader)) {
      return { ok: false, code: "APK_TAMPERED" };
    }
  }
  if (isLegacyMobile) {
    const allowedCerts = getAllowedCertFingerprints();
    if (certHeader && !allowedCerts.has(certHeader)) {
      return { ok: false, code: "APK_TAMPERED" };
    }
    const mustVerifyCert =
      process.env.NOVA_REQUIRE_CERT === "1" ||
      versionAtLeast(version, MIN_CERT_ENFORCED_VERSION);
    if (mustVerifyCert && (!certHeader || !allowedCerts.has(certHeader))) {
      return { ok: false, code: "APK_TAMPERED" };
    }
  }
  return { ok: true };
}

/** Client id header value (first entry), or "" when absent (web). */
export function getNovaClientId(
  headers: Record<string, string | string[] | undefined>,
): string {
  const raw = headers["x-nova-client"];
  return (Array.isArray(raw) ? raw[0] ?? "" : raw ?? "").trim();
}

/** True only when X-Nova-Cert is present and matches an official fingerprint. */
export function hasValidCertHeader(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const raw = headers["x-nova-cert"];
  const cert = normalizeCertFingerprint(Array.isArray(raw) ? raw[0] ?? "" : raw ?? "");
  return cert.length === 64 && getAllowedCertFingerprints().has(cert);
}

// تحقق من مطابقة APP_SECRET (يُستخدم في مسارات الأدمن)
export function checkAppSecret(provided: string | undefined): boolean {
  const secret = process.env.APP_SECRET;
  // في الإنتاج: رفض كل الطلبات إذا لم يكن APP_SECRET مضبوطاً
  if (!secret) {
    console.warn("[security] ⛔ APP_SECRET غير مضبوط — رفض جميع طلبات relay");
    return false;
  }
  if (!provided) return false;
  // مقارنة timing-safe لمنع timing attacks
  try {
    const a = Buffer.from(provided.padEnd(64, " ").slice(0, 64));
    const b = Buffer.from(secret.padEnd(64, " ").slice(0, 64));
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. توكن قصير العمر (5 دقائق) — مُوقَّع بـ HMAC-SHA256
// ═══════════════════════════════════════════════════════════════════════════════
const TOKEN_TTL = 300; // 5 دقائق
const USER_TOKEN_TTL = 30 * 24 * 60 * 60; // 30 يوماً — جلسة الموبايل
const DOWNLOAD_TOKEN_TTL = 72 * 60 * 60; // 3 أيام للتوكنات الجديدة
const DOWNLOAD_TOKEN_MAX_TTL = 7 * 24 * 60 * 60; // قبول توكنات قديمة حتى انتهائها

export function issueAnonToken(scope: "anime" | "film" = "anime"): { token: string; exp: number } {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + TOKEN_TTL;
  const payload = `anon.${scope}.${now}.${exp}`;
  const sig = createHmac("sha256", getSecret())
    .update(payload)
    .digest("base64url")
    .slice(0, 24);
  return { token: `${payload}.${sig}`, exp };
}

export function validateAnonToken(token: string, expectedScope?: "anime" | "film"): boolean {
  if (!token) return false;
  const parts = token.split(".");
  // New scoped format: anon.<scope>.<iat>.<exp>.<sig>
  // Legacy 3-part tokens (pre-scope, 5-min TTL) stay valid until they expire;
  // they cannot be forged without APP_SECRET.
  let payload = ""; let iat = ""; let exp = ""; let sig = "";
  if (parts.length === 5 && parts[0] === "anon" && (parts[1] === "anime" || parts[1] === "film")) {
    if (expectedScope && parts[1] !== expectedScope) return false;
    payload = parts.slice(0, 4).join("."); iat = parts[2]; exp = parts[3]; sig = parts[4];
  } else if (parts.length === 3) {
    [iat, exp, sig] = parts; payload = `${iat}.${exp}`;
  } else return false;
  try {
    const iatNum = Number(iat);
    const expNum = parseInt(exp, 10);
    const now = Math.floor(Date.now() / 1000);
    if (
      !Number.isSafeInteger(iatNum) ||
      !Number.isSafeInteger(expNum) ||
      iatNum > now + 30 ||
      expNum <= iatNum ||
      expNum - iatNum > TOKEN_TTL ||
      now > expNum
    ) return false;
    const expectedSig = createHmac("sha256", getSecret())
      .update(payload).digest("base64url").slice(0, 24);
    const a = Buffer.from(sig.padEnd(36));
    const b = Buffer.from(expectedSig.padEnd(36));
    return a.length === b.length && timingSafeEqual(a, b);
  } catch { return false; }
}

/** توكن موقّع للتنزيلات التي يملكها DownloadManager بعد إغلاق التطبيق. */
export function issueDownloadToken(scope: "anime" | "film" = "anime"): { token: string; exp: number } {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + DOWNLOAD_TOKEN_TTL;
  const payload = `download.${scope}.${now}.${exp}`;
  const sig = createHmac("sha256", getSecret())
    .update(payload)
    .digest("base64url");
  return { token: `${payload}.${sig}`, exp };
}

export function validateDownloadToken(token: string, expectedScope?: "anime" | "film"): boolean {
  if (!token) return false;
  const parts = token.split(".");
  // New: download.<scope>.<iat>.<exp>.<sig>; legacy 4-part accepted until expiry.
  let iat = ""; let exp = ""; let sig = ""; let payload = "";
  if (parts.length === 5 && parts[0] === "download" && (parts[1] === "anime" || parts[1] === "film")) {
    if (expectedScope && parts[1] !== expectedScope) return false;
    payload = parts.slice(0, 4).join("."); iat = parts[2]; exp = parts[3]; sig = parts[4];
  } else if (parts.length === 4 && parts[0] === "download") {
    [, iat, exp, sig] = parts; payload = `download.${iat}.${exp}`;
  } else return false;
  try {
    const iatNum = Number(iat);
    const expNum = Number(exp);
    const now = Math.floor(Date.now() / 1000);
    if (
      !Number.isSafeInteger(iatNum) ||
      !Number.isSafeInteger(expNum) ||
      iatNum > now + 30 ||
      expNum <= iatNum ||
      expNum - iatNum > DOWNLOAD_TOKEN_MAX_TTL ||
      now > expNum
    ) {
      return false;
    }
    const expected = createHmac("sha256", getSecret()).update(payload).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** توكن جلسة موقّع للموبايل — لا يعتمد على Cookie ولا يسمح بانتحال user id. */
export type AppScope = "anime" | "film";

/** نطاق التطبيق من هيدر العميل الرسمي؛ غيابه = أنمي نوفا (ويب/نسخ قديمة). */
export function getRequestAppScope(req: { headers: Record<string, string | string[] | undefined> }): AppScope {
  const raw = req.headers["x-nova-client"];
  const clientId = Array.isArray(raw) ? raw[0] : raw;
  return clientId === NOVA_FILM_CLIENT_ID ? "film" : "anime";
}

export function issueUserToken(userId: string, scope: AppScope = "anime"): { token: string; exp: number } {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + USER_TOKEN_TTL;
  const payload = `${scope === "film" ? "userf" : "user"}.${userId}.${now}.${exp}`;
  const sig = createHmac("sha256", getSecret())
    .update(payload)
    .digest("base64url");
  return { token: `${payload}.${sig}`, exp };
}

export function getUserTokenInfo(token: string | undefined): { userId: string; scope: AppScope } | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 5 || (parts[0] !== "user" && parts[0] !== "userf")) return null;
  const [kind, userId, iat, exp, sig] = parts;
  if (!userId || userId.includes(".") || !/^\d+$/.test(iat) || !/^\d+$/.test(exp)) return null;
  const now = Math.floor(Date.now() / 1000);
  if (Number(iat) > now + 30 || Number(exp) <= Number(iat) || now > Number(exp)) return null;
  const payload = `${kind}.${userId}.${iat}.${exp}`;
  const expected = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    // التوكنات القديمة بلا نطاق = حساب أنمي نوفا فقط.
    return a.length === b.length && timingSafeEqual(a, b)
      ? { userId, scope: kind === "userf" ? "film" as const : "anime" as const }
      : null;
  } catch {
    return null;
  }
}

export function getUserIdFromToken(token: string | undefined): string | null {
  return getUserTokenInfo(token)?.userId || null;
}

export type DeviceUserTokenInfo = {
  userId: string;
  deviceId: string;
  exp: number;
};

/** Issue a separate token for a TV. Its device id lets the server revoke it. */
export function issueDeviceUserToken(userId: string, deviceId: string): { token: string; exp: number } {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + USER_TOKEN_TTL;
  const encodedDeviceId = Buffer.from(deviceId, "utf8").toString("base64url");
  const payload = `device.${userId}.${encodedDeviceId}.${now}.${exp}`;
  const sig = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  return { token: `${payload}.${sig}`, exp };
}

export function getDeviceUserTokenInfo(token: string | undefined): DeviceUserTokenInfo | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 6 || parts[0] !== "device") return null;
  const [, userId, encodedDeviceId, iat, exp, sig] = parts;
  if (!userId || !encodedDeviceId || !/^\d+$/.test(iat) || !/^\d+$/.test(exp)) return null;
  const now = Math.floor(Date.now() / 1000);
  if (Number(iat) > now + 30 || Number(exp) <= Number(iat) || now > Number(exp)) return null;
  const payload = `device.${userId}.${encodedDeviceId}.${iat}.${exp}`;
  const expected = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const deviceId = Buffer.from(encodedDeviceId, "base64url").toString("utf8");
    if (!/^[A-Za-z0-9._:-]{6,160}$/.test(deviceId)) return null;
    return { userId, deviceId, exp: Number(exp) };
  } catch {
    return null;
  }
}

export function getMobileUserId(req: { headers: Record<string, string | string[] | undefined> }): string | null {
  const raw = req.headers["x-user-token"];
  const token = Array.isArray(raw) ? raw[0] : raw;
  return getUserIdFromToken(token) || getDeviceUserTokenInfo(token)?.userId || null;
}

export function getMobileUserAuth(req: { headers: Record<string, string | string[] | undefined> }): { userId: string; scope: AppScope } | null {
  const raw = req.headers["x-user-token"];
  const token = Array.isArray(raw) ? raw[0] : raw;
  const info = getUserTokenInfo(token);
  if (info) return info;
  const device = getDeviceUserTokenInfo(token);
  return device ? { userId: device.userId, scope: "anime" } : null;
}

/**
 * فصل الحسابات كلياً: توكن تطبيق لا يعمل في التطبيق الآخر.
 * يُركّب قبل مسارات الحساب والبيانات في app.ts.
 */
export function accountScopeGuard(req: any, res: any, next: any): void {
  const auth = getMobileUserAuth(req);
  if (auth && auth.scope !== getRequestAppScope(req)) {
    res.status(401).json({
      error: auth.scope === "anime"
        ? "حسابات نوفا فيلم منفصلة عن أنمي نوفا. سجّل حساباً جديداً في نوفا فيلم."
        : "حسابات أنمي نوفا منفصلة عن نوفا فيلم. سجّل حساباً جديداً في أنمي نوفا.",
      code: "ACCOUNT_SEPARATED",
    });
    return;
  }
  next();
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2. تشفير/فك تشفير قيم URL
//    g2 = AES-256-GCM (سرية + تحقق من سلامة القيمة)
//    الصيغة: g2:<iv hex>.<tag hex>.<ciphertext hex>
//    تُقبل الصيغة hex القديمة للروابط المخزنة مسبقاً فقط أثناء الانتقال.
// ═══════════════════════════════════════════════════════════════════════════════
const GCM_PREFIX = "g2:";
const GCM_AAD = Buffer.from("anime-nova-proxy-v2", "utf8");

export function encryptParam(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getSecret(), iv);
  cipher.setAAD(GCM_AAD);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${GCM_PREFIX}${iv.toString("hex")}.${tag.toString("hex")}.${enc.toString("hex")}`;
}

export function decryptParam(enc: string): string {
  if (enc.startsWith(GCM_PREFIX)) {
    const parts = enc.slice(GCM_PREFIX.length).split(".");
    if (parts.length !== 3) throw new Error("invalid encrypted parameter");
    const [ivHex, tagHex, dataHex] = parts;
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const data = Buffer.from(dataHex, "hex");
    if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
      throw new Error("invalid encrypted parameter");
    }
    const decipher = createDecipheriv("aes-256-gcm", getSecret(), iv);
    decipher.setAAD(GCM_AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }

  // Legacy AES-CBC values remain readable so cached source rows do not all
  // break at once. New values are always GCM and therefore authenticated.
  if (/^[0-9a-f]{64,}$/i.test(enc)) {
    const iv = Buffer.from(enc.slice(0, 32), "hex");
    const data = Buffer.from(enc.slice(32), "hex");
    if (iv.length !== 16 || data.length === 0) throw new Error("invalid encrypted parameter");
    const decipher = createDecipheriv("aes-256-cbc", getSecret(), iv);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }
  throw new Error("invalid encrypted parameter");
}

// هل القيمة مُشفَّرة بـ encryptParam؟ (hex خالص ≥ 64 حرف، لا تبدأ بـ http أو /)
export function isEncrypted(s: string): boolean {
  if (!s || s.startsWith("http") || s.startsWith("/") || s.startsWith("%")) return false;
  return s.startsWith(GCM_PREFIX) || /^[0-9a-f]{64,}$/i.test(s);
}

// تشفير params في روابط الـ proxy الداخلية
export function encryptProxyUrl(proxyUrl: string): string {
  if (!proxyUrl.startsWith("/api/anime/")) return proxyUrl;
  try {
    const u = new URL(proxyUrl, "http://x");
    const url = u.searchParams.get("url");
    const ref = u.searchParams.get("ref");
    if (url && !isEncrypted(url)) u.searchParams.set("url", encryptParam(url));
    if (ref && !isEncrypted(ref)) u.searchParams.set("ref", encryptParam(ref));
    return u.pathname + "?" + u.searchParams.toString();
  } catch {
    return proxyUrl;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 3. Rate Limiter داخل الذاكرة (بدون مكتبات خارجية)
// ═══════════════════════════════════════════════════════════════════════════════
const rlMap = new Map<string, { count: number; reset: number }>();

// تنظيف كل دقيقة
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rlMap) if (now > v.reset) rlMap.delete(k);
}, 60_000).unref();

export function checkRateLimit(
  ip: string,
  limit: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const entry = rlMap.get(ip);
  if (!entry || now > entry.reset) {
    rlMap.set(ip, { count: 1, reset: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count++;
  return true;
}


const _mediaAuthStats = new Map<string, number>();
const _mediaAuthSince = new Date().toISOString();
export function recordMediaAuth(kind: string | null, appScope: string, routeKind: string): void {
  const key = appScope + ":" + routeKind + ":" + (kind || "rejected");
  _mediaAuthStats.set(key, (_mediaAuthStats.get(key) || 0) + 1);
}
export function mediaAuthStatsSnapshot(): { since: string; counts: Record<string, number> } {
  return { since: _mediaAuthSince, counts: Object.fromEntries([..._mediaAuthStats.entries()].sort()) };
}

export type MediaAuthKind = "token" | "download" | "encrypted" | "grace" | "internal";
/**
 * Authorization for proxy/media/watch-src routes. Accepts, in order:
 * trusted internal / direct loopback, valid app token (header or _tok),
 * valid download token (header or dlToken), a server-issued AES-GCM
 * encrypted url parameter (unforgeable; how player segment URLs work),
 * and — only when allowGrace — a recently-authenticated client IP
 * (transitional, see noteAuthenticatedClientIp).
 */
export function mediaAuthorizationKind(
  req: {
    headers: Record<string, string | string[] | undefined>;
    query?: Record<string, unknown>;
    socket?: { remoteAddress?: string };
    ip?: string;
  },
  opts: { allowGrace?: boolean } = {},
): MediaAuthKind | null {
  if (isTrustedInternalRequest(req) || isDirectLoopbackRequest(req)) return "internal";
  const q = (req.query || {}) as Record<string, unknown>;
  const header = (name: string) => {
    const v = req.headers[name];
    return (Array.isArray(v) ? v[0] : v) || "";
  };
  const appToken = header("x-app-token") || String(q._tok || "");
  if (appToken && validateAnonToken(appToken)) return "token";
  const dlToken = header("x-download-token") || String(q.dlToken || q.downloadToken || "");
  if (dlToken && validateDownloadToken(dlToken)) return "download";
  const rawUrl = String(q.url || q.u || "");
  if (rawUrl.startsWith("g2:")) {
    try {
      const plain = decryptParam(rawUrl);
      if (isSafeExternalUrl(plain)) return "encrypted";
    } catch { /* forged/corrupt encrypted param */ }
  }
  if (opts.allowGrace !== false && hasRecentAuthenticatedClientIp(getClientIp(req))) return "grace";
  return null;
}
