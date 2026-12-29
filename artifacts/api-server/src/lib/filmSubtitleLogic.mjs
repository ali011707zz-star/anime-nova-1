/**
 * Pure helpers for ranking & cleaning Nova Film subtitles so streaming WEB-DL
 * releases never pick out-of-sync CAM/DCPRIP tracks or display raw ASS tags.
 */

const DIGITAL_RELEASE_RE = /\b(web[\s._-]?dl|web[\s._-]?rip|bluray|blu[\s._-]?ray|bdrip|brrip|hdrip|amzn|nf|netflix|dsnp|atvp|itunes|hmax|ma)\b/i;
const CAM_RELEASE_RE = /\b(cam|hdcam|ts|hdts|telesync|telecine|tc|dcprip|dcp[\s._-]?rip|screener|dvdscr|scr|workprint|r5)\b/i;
const HEARING_IMPAIRED_RE = /\b(sdh|hi|cc)\b/i;

export function classifySubtitleRelease(item) {
  const meta = [
    item?.subtitleFileName,
    item?.movieReleaseName,
    item?.releaseGroup,
    item?.releaseOther,
  ]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");

  const isCam = CAM_RELEASE_RE.test(meta);
  const isDigital = !isCam && DIGITAL_RELEASE_RE.test(meta);
  const isHi = HEARING_IMPAIRED_RE.test(meta);
  const fps = Number(item?.fpsMilli || 0);
  const isStandardFps = fps === 23976 || fps === 24000 || fps === 23980;

  let score = 0;
  if (isDigital) score += 35;
  if (isCam) score -= 70;
  if (isStandardFps) score += 6;
  if (isHi) score -= 4;

  const tier = isCam ? "cam" : isDigital ? "web" : "std";
  return { score, tier, isCam, isDigital };
}

export function rankStremioSubtitles(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row, index) => ({
      row,
      index,
      ...classifySubtitleRelease(row),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.index - b.index;
    });
}

export function cleanSubtitleTextToVtt(text) {
  const norm = String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  if (!norm) return "";

  // Strip ASS/SSA inline override tags (e.g. fad, an8, color/font codes)
  const stripped = norm.replace(/\{\\[^}\n]{1,200}\}/g, "");

  if (/^WEBVTT\b/i.test(stripped)) {
    return stripped + "\n";
  }
  const body = stripped.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  return "WEBVTT\n\n" + body + "\n";
}

export function filmArabicTrackPriority(track) {
  const id = String(track?.id || "");
  if (id.startsWith("ar-stremio-web")) return 0;
  if (id.startsWith("mb-sub") || id.startsWith("vh-sub")) return 1;
  if (id.startsWith("ar-stremio-std") || id.startsWith("ar-stremio-")) {
    return id.startsWith("ar-stremio-cam") ? 6 : 2;
  }
  if (id.startsWith("ar-opensubs")) return 3;
  if (id === "ar-cdn-v2") return 4;
  if (id.startsWith("ar-vdrk") || id.startsWith("ar-cdn")) return 5;
  return 7;
}
