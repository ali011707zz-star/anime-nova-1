import crypto from "node:crypto";

export const CASTLE_HOSTS = [
  "https://api.hwnou.com",
  "https://api.flucn.com",
  "https://api.fszcxy.com",
  "https://api.castlemov.in",
];

export const CASTLE_CHANNEL = "IndiaA";
export const CASTLE_CLIENT_TYPE = "1";
export const CASTLE_LANG = "en-US";
export const CASTLE_PACKAGE = "com.external.castle";
export const CASTLE_APK_SIGN_KEY = "ED0955EB04E67A1D9F3305B95454FED485261475";
const CASTLE_JNI_SUFFIX = Buffer.from("T!BgJB", "utf8");

export const ISO_TO_CASTLE_LANGS = {
  en: ["english", "ost", "original"],
  ko: ["korean", "ost", "original"],
  ja: ["japanese", "ost", "original"],
  zh: ["chinese", "mandarin", "cantonese", "ost", "original"],
  es: ["spanish", "ost", "original"],
  fr: ["french", "ost", "original"],
  de: ["german", "ost", "original"],
  it: ["italian", "ost", "original"],
  pt: ["portuguese", "ost", "original"],
  ru: ["russian", "ost", "original"],
  hi: ["hindi", "ost", "original"],
  ta: ["tamil", "ost", "original"],
  te: ["telugu", "ost", "original"],
  ml: ["malayalam", "ost", "original"],
  kn: ["kannada", "ost", "original"],
  th: ["thai", "ost", "original"],
  tr: ["turkish", "ost", "original"],
  ar: ["arabic", "ost", "original"],
};

const DUB_AVOID_FOR_NON_INDIAN = new Set([
  "hindi",
  "tamil",
  "telugu",
  "malayalam",
  "kannada",
  "marathi",
  "punjabi",
  "bengali",
  "bhojpuri",
]);

const INDIAN_ISO = new Set(["hi", "ta", "te", "ml", "kn", "mr", "pa", "bn"]);

export function deriveCastleAesKey(base64Key) {
  const raw = Buffer.from(String(base64Key || "").trim(), "base64");
  if (!raw.length) throw new Error("Empty Castle security key");
  return Buffer.concat([raw, CASTLE_JNI_SUFFIX]).subarray(0, 16);
}

export function decryptCastlePayload(rawText, aesKey) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  try {
    const ct = Buffer.from(trimmed, "base64");
    const decipher = crypto.createDecipheriv("aes-128-cbc", aesKey, aesKey);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    return JSON.parse(pt);
  } catch {
    return null;
  }
}

export function normalizeCastleTitle(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isCastleTvType(movieType) {
  const n = Number(movieType);
  return n === 1 || n === 3 || n === 5;
}

function extractSequelNumbers(normTitle) {
  const nums = new Set();
  const romanMap = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
  for (const tok of String(normTitle || "").split(" ")) {
    if (!tok) continue;
    if (/^[2-9]$|^1[0-9]$/.test(tok)) nums.add(tok);
    else if (romanMap[tok]) nums.add(romanMap[tok]);
  }
  return nums;
}

function sameSequelNumbers(aSet, bSet) {
  if (aSet.size !== bSet.size) return false;
  for (const v of aSet) if (!bSet.has(v)) return false;
  return true;
}

export function pickBestCastleCandidate(rows, queryTitle, wantType, wantYear = 0) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const qNorm = normalizeCastleTitle(queryTitle);
  if (!qNorm) return null;
  const qTokens = qNorm.split(" ").filter(Boolean);
  const qSeqNums = extractSequelNumbers(qNorm);
  const wantTv = wantType === "tv";
  let best = null;
  let bestScore = -1;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const id = String(row.movieId || row.id || row.redirectId || "").trim();
    if (!id || id === "0" || id === "null") continue;
    const title = String(row.title || row.name || "").trim();
    const tNorm = normalizeCastleTitle(title);
    if (!tNorm) continue;
    const rowIsTv = isCastleTvType(row.movieType);
    // Never cross-match movie vs TV series (causes wrong movie/series playback!)
    if (rowIsTv !== wantTv) continue;
    // Strict year filter when both years are known
    let yearBonus = 0;
    if (wantYear > 1900 && row.publishTime) {
      const y = new Date(Number(row.publishTime)).getUTCFullYear();
      if (Number.isFinite(y) && y > 1900) {
        const diff = Math.abs(y - wantYear);
        if (diff >= 3) continue;
        if (diff === 0) yearBonus = 20;
        else if (diff === 1) yearBonus = 10;
      }
    }
    const tTokens = tNorm.split(" ").filter(Boolean);
    const tSet = new Set(tTokens);
    const tSeqNums = extractSequelNumbers(tNorm);
    // Never match "Avatar" to "Avatar 2" or "Smile" to "Smile 2"
    if (!sameSequelNumbers(qSeqNums, tSeqNums)) continue;

    let score = 0;
    if (tNorm === qNorm) {
      score += 110;
    } else {
      const matched = qTokens.filter((tok) => tSet.has(tok)).length;
      const ratio = qTokens.length ? matched / Math.max(qTokens.length, tSet.size) : 0;
      if (ratio < 0.72) continue;
      score += Math.round(ratio * 85);
    }
    score += 35 + yearBonus;
    if (score > bestScore) {
      bestScore = score;
      best = {
        movieId: id,
        title,
        isTv: rowIsTv,
        score,
      };
    }
  }
  return best && best.score >= 85 ? best : null;
}

export function pickOriginalCastleAudioTrack(tracks, origLangIso = "") {
  if (!Array.isArray(tracks) || !tracks.length) return null;
  const iso = String(origLangIso || "").trim().toLowerCase().slice(0, 2);
  const preferredNames = ISO_TO_CASTLE_LANGS[iso] || (iso ? [] : ["english", "ost", "original"]);

  const normalized = tracks
    .filter((t) => t && typeof t === "object" && t.languageId)
    .map((t) => ({
      languageId: String(t.languageId),
      languageName: String(t.languageName || "").trim(),
      low: String(t.languageName || "").trim().toLowerCase(),
    }));
  if (!normalized.length) return null;

  for (const pref of preferredNames) {
    const exact = normalized.find((t) => t.low === pref || t.low.includes(pref));
    if (exact) return exact;
  }

  // Never fall back to Hindi/Tamil/Telugu dub for non-Indian titles.
  if (!INDIAN_ISO.has(iso)) {
    const eng = normalized.find((t) => t.low.includes("english") || t.low === "ost" || t.low.includes("original"));
    if (eng) return eng;
    const nonIndianDub = normalized.find((t) => ![...DUB_AVOID_FOR_NON_INDIAN].some((d) => t.low.includes(d)));
    return nonIndianDub || null;
  }

  return normalized[0];
}

export function isSignedCastleUrl(url) {
  const s = String(url || "");
  return /Signature=|KeyName=|Expires=/i.test(s);
}

export function isCastlePreviewStream(streamData) {
  if (!streamData || typeof streamData !== "object") return true;
  if (streamData.isPreview === true) return true;
  const url = String(streamData.videoUrl || "").trim();
  if (!url.startsWith("http")) return true;
  return url.toLowerCase().includes("index_preview");
}
