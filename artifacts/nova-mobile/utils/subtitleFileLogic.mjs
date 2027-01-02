// Pure logic for downloading subtitle files alone (Anime NOVA).
// No React Native dependencies: candidate building, cue parsing, SRT output.
import { normalizeSubLang, extractInnerSubtitleUrl, isLikelyArabicSubtitleUrl } from "./offlineSubtitleLogic.mjs";

export function buildSubtitleFileCandidates({ subtitleUrl, subtitleTracks, isArabic, hardsubbed, baseUrl } = {}) {
  if (hardsubbed) return [];
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const out = [];
  const seen = new Set();
  const push = (kind, lang, url, label) => {
    const clean = String(url || "").trim();
    if (!clean || clean.startsWith("file://")) return;
    const key = `${kind}|${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, lang, url: clean, label });
  };
  const abs = (u) => {
    const clean = String(u || "").trim();
    if (!clean || clean.startsWith("file://")) return "";
    if (/^https?:\/\//i.test(clean)) return clean;
    return base ? `${base}/${clean.replace(/^\/+/, "")}` : clean;
  };
  const addTrack = (rawLang, rawLabel, rawUrl) => {
    const url = abs(rawUrl);
    if (!url || url.startsWith("file://")) return;
    if (url.includes("translate-vtt")) {
      push("ar-auto", "ar", url.replace("/translate-vtt-stream?", "/translate-vtt?"), "عربي (ترجمة آلية)");
      const inner = extractInnerSubtitleUrl(url);
      if (inner && inner !== url) push("en", "en", abs(inner), "English");
      return;
    }
    const lang = normalizeSubLang(rawLang, rawLabel) || (isLikelyArabicSubtitleUrl(url) ? "ar" : "en");
    if (lang === "ar") {
      push("ar", "ar", url, rawLabel || "عربي");
      return;
    }
    push(lang, lang, url, rawLabel || (lang === "en" ? "English" : lang));
    // Machine Arabic from any non-Arabic track, unless a native Arabic
    // track is already present (checked after collecting all tracks).
    if (base) {
      push("ar-auto", "ar", `${base}/api/anime/translate-vtt?url=${encodeURIComponent(url)}&from=${lang}&to=ar`, "عربي (ترجمة آلية)");
    }
  };

  if (Array.isArray(subtitleTracks)) {
    for (const tr of subtitleTracks) {
      if (tr?.url) addTrack(tr.lang, tr.label, tr.url);
    }
  }
  const primary = String(subtitleUrl || "").trim();
  if (primary) {
    if (primary.includes("translate-vtt") || !isArabic) addTrack("", "", primary);
    else push("ar", "ar", abs(primary), "عربي");
  }

  const hasNativeAr = out.some((c) => c.kind === "ar");
  const filtered = hasNativeAr ? out.filter((c) => c.kind !== "ar-auto") : out;
  const rank = (k) => (k === "ar" ? 0 : k === "ar-auto" ? 1 : k === "en" ? 2 : 3);
  const deduped = [];
  const seenKind = new Set();
  for (const c of filtered.sort((a, b) => rank(a.kind) - rank(b.kind))) {
    if (seenKind.has(c.kind)) continue;
    seenKind.add(c.kind);
    deduped.push(c);
  }
  return deduped;
}

export function subtitleFileBaseName(title, episode, kind) {
  const cleaned = String(title || "")
    .normalize("NFKC")
    .replace(/[\/\\:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 70)
    .trim();
  const base = cleaned || "Anime NOVA";
  const ep = Number(episode);
  const epPart = Number.isFinite(ep) && ep > 0 ? ` - حلقة ${ep}` : "";
  const suffix = kind === "ar-auto" ? "ar-auto" : String(kind || "ar").replace(/[^a-z-]/gi, "") || "ar";
  return `${base}${epPart}.${suffix}`;
}

function parseTimeToSeconds(value) {
  const parts = String(value || "").trim().replace(",", ".").split(":");
  let sec = 0;
  for (const p of parts) sec = sec * 60 + parseFloat(p);
  return Number.isFinite(sec) ? sec : 0;
}

export function parseSubtitleCues(body) {
  const text = String(body || "");
  // translate-vtt JSON: { cues: [{ timing, text }] }
  try {
    const payload = JSON.parse(text);
    if (Array.isArray(payload?.cues)) {
      return payload.cues
        .map((c) => {
          const pts = String(c.timing || "").split("-->");
          return {
            start: parseTimeToSeconds(pts[0]),
            end: parseTimeToSeconds(pts[1]),
            text: String(c.text || "").trim(),
          };
        })
        .filter((c) => c.end > c.start && c.text);
    }
  } catch {}
  // ASS/SSA dialogue lines
  if (/\[Events\]/i.test(text) && /^Dialogue:/im.test(text)) {
    const cues = [];
    for (const line of text.split(/\r?\n/)) {
      if (!/^Dialogue:/i.test(line)) continue;
      const fields = line.replace(/^Dialogue:\s*/i, "").split(",");
      if (fields.length < 10) continue;
      const start = parseTimeToSeconds(fields[1]);
      const end = parseTimeToSeconds(fields[2]);
      const txt = fields.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\N/g, "\n").trim();
      if (end > start && txt) cues.push({ start, end, text: txt });
    }
    if (cues.length) return cues.sort((a, b) => a.start - b.start);
  }
  // VTT / SRT blocks
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const cues = [];
  for (const block of normalized.split(/\n\n+/)) {
    const lines = block.trim().split("\n");
    let ti = lines.findIndex((l) => l.includes("-->"));
    if (ti === -1) continue;
    const m = lines[ti].match(/(\d[\d:.,]*)\s*-->\s*(\d[\d:.,]*)/);
    if (!m) continue;
    const start = parseTimeToSeconds(m[1]);
    const end = parseTimeToSeconds(m[2]);
    const txt = lines.slice(ti + 1)
      .map((l) => l.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim())
      .filter(Boolean)
      .join("\n");
    if (end > start && txt) cues.push({ start, end, text: txt });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const milli = ms % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(milli, 3)}`;
}

export function cuesToSrt(cues) {
  const clean = (Array.isArray(cues) ? cues : [])
    .filter((c) => c && c.end > c.start && String(c.text || "").trim())
    .sort((a, b) => a.start - b.start);
  return clean
    .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${String(c.text).trim()}\n`)
    .join("\n");
}
