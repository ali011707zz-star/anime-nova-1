import crypto from "node:crypto";

export const MOVIEBOX_WEB_API = "https://h5-api.aoneroom.com";
export const MOVIEBOX_WEB_ORIGIN = "https://movieboxhd.net";
export const MOVIEBOX_WEB_REFERER = "https://movieboxhd.net/";

const MOVIEBOX_CDN_SUFFIXES = [
  "aoneroom.com",
  "movieboxhd.net",
  "moviebox.ph",
  "themoviebox.xyz",
  "fmoviesunblocked.net",
  "hakunaymatata.com",
];

// Known 23-second anti-piracy placeholder trap returned by legacy mobile endpoints.
const MOVIEBOX_PLACEHOLDER_MARKERS = [
  "b164fbfb4347792950bdfbfb563d39d9",
  "macdn.aoneroom.com",
  "please_update",
];

function stripArabicDiacritics(s) {
  return String(s || "").replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "");
}

export function isArabicMovieBoxCaption(lan, lanName) {
  const l = String(lan || "").trim().toLowerCase();
  if (l === "ar" || l.startsWith("ar-") || l.startsWith("ar_")) return true;
  const cleanName = stripArabicDiacritics(String(lanName || "")).toLowerCase();
  return cleanName.includes("arab") || cleanName.includes("عرب");
}

export function createMovieBoxWebClientToken(nowMs = Date.now()) {
  const seconds = String(Math.floor(Number(nowMs) / 1000));
  const reversed = seconds.split("").reverse().join("");
  const hash = crypto.createHash("md5").update(reversed).digest("hex");
  return `${seconds},${hash}`;
}

export function isMovieBoxCdnUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl || "").trim()).hostname.toLowerCase();
    return MOVIEBOX_CDN_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function isMovieBoxPlaceholderUrl(rawUrl) {
  const lower = String(rawUrl || "").trim().toLowerCase();
  if (!lower) return true;
  return MOVIEBOX_PLACEHOLDER_MARKERS.some((marker) => lower.includes(marker));
}

export function buildMovieBoxWebHeaders(userAgent, nowMs = Date.now()) {
  return {
    "User-Agent": String(userAgent || "Mozilla/5.0"),
    Accept: "application/json, text/plain, */*",
    "Accept-Encoding": "identity",
    Referer: MOVIEBOX_WEB_REFERER,
    Origin: MOVIEBOX_WEB_ORIGIN,
    "X-Client-Token": createMovieBoxWebClientToken(nowMs),
  };
}

export function buildMovieBoxCdnHeaders(userAgent) {
  return {
    Referer: MOVIEBOX_WEB_REFERER,
    Origin: MOVIEBOX_WEB_ORIGIN,
    "User-Agent": String(userAgent || "Mozilla/5.0"),
    "Accept-Encoding": "identity",
  };
}

function parseResolutionNumber(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  const text = String(raw || "");
  const m = text.match(/(\d{3,4})/);
  return m ? Number.parseInt(m[1], 10) || 0 : 0;
}

export function normalizeMovieBoxStreams(rawStreams) {
  if (!Array.isArray(rawStreams)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawStreams) {
    if (!item || typeof item !== "object") continue;
    if (item.hasDrm === true || item.drm === true) continue;
    const url = String(item.url || "").trim();
    if (!url.startsWith("https://") && !url.startsWith("http://")) continue;
    if (isMovieBoxPlaceholderUrl(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const resolution =
      parseResolutionNumber(item.resolution) ||
      parseResolutionNumber(item.resolutions) ||
      (Array.isArray(item.resolutions) ? Math.max(0, ...item.resolutions.map(parseResolutionNumber)) : 0);
    out.push({
      id: String(item.id || ""),
      url,
      resolution,
    });
  }
  out.sort((a, b) => b.resolution - a.resolution);
  return out;
}

export function normalizeMovieBoxCaptions(rawCaptions) {
  if (!Array.isArray(rawCaptions)) return [];
  const seen = new Set();
  const valid = [];
  for (const cap of rawCaptions) {
    if (!cap || typeof cap !== "object") continue;
    const url = String(cap.url || cap.src || "").trim();
    if (!url.startsWith("http")) continue;
    if (seen.has(url)) continue;
    const lan = String(cap.lan || cap.lang || cap.language || "").trim();
    const lanName = String(cap.lanName || cap.label || lan).trim();
    const isAr = isArabicMovieBoxCaption(lan, lanName);
    const isEn = lan.toLowerCase() === "en" || lan.toLowerCase().startsWith("en-");
    if (!isAr && !isEn) continue;
    seen.add(url);
    valid.push({
      lan: isAr ? "ar" : "en",
      lanName: isAr ? "العربية" : "English",
      url,
      isAr,
    });
  }
  valid.sort((a, b) => Number(b.isAr) - Number(a.isAr));
  return valid;
}
