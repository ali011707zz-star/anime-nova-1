/**
 * Pure logic for phone-direct ANIFOX (FX) source resolution (0% VPS video load).
 *
 * Uses the lightweight imported ANIFOX catalog (4,133 titles) for title/episode
 * lookup, then extracts playable direct streams on the user's phone ONLY for the
 * requested quality using fastest-first host ranking:
 *   direct MP4 (sanime/CDN ~80ms) -> mp4upload (~250ms) -> archive.org (~950ms)
 *   -> mediafire (~500ms) -> uqload (~400ms).
 */

export const ANIFOX_SITE_KEY = "anifox";

const HOST_PRIORITY = Object.freeze({
  direct_mp4: 100,
  mediafire: 95,
  archive: 88,
  mp4upload: 76,
  uqload: 65,
});

export function normalizeAnifoxTitle(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[’'`"“”«»]/g, "")
    .replace(/[:：\-–—_\/\\|()\[\]{}.,!?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractSeasonMarker(raw) {
  const s = normalizeAnifoxTitle(raw);
  const m1 = s.match(/\b(?:season|part|cour)\s*(\d+)\b/i);
  if (m1) return Number(m1[1]);
  const m2 = s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/i);
  if (m2) return Number(m2[1]);
  const m3 = s.match(/\bs(\d+)\b/i);
  if (m3) return Number(m3[1]);
  const m4 = s.match(/\s(ii|iii|iv|v)$/);
  if (m4) {
    const map = { ii: 2, iii: 3, iv: 4, v: 5 };
    return map[m4[1]] || null;
  }
  return null;
}

export function isMovieOrSpecialTitle(raw) {
  const s = normalizeAnifoxTitle(raw);
  return /\b(movie|film|ova|ona|special|recap|3d2y|episode of)\b/i.test(s);
}

export function buildAnifoxSearchQueries({ title, english, titles = [] }) {
  const rawList = [title, english, ...(Array.isArray(titles) ? titles : [])]
    .map((v) => String(v || "").trim())
    .filter((v) => v.length >= 2);
  const seen = new Set();
  const out = [];
  const push = (q) => {
    const clean = String(q || "").trim();
    const norm = normalizeAnifoxTitle(clean);
    if (!norm || norm.length < 2 || seen.has(norm)) return;
    seen.add(norm);
    out.push(clean);
  };
  for (const item of rawList) {
    push(item);
    // Strip subtitle after colon for better catalog hits (e.g. "Solo Leveling: Arise..." -> "Solo Leveling")
    const beforeColon = item.split(/[:：]/)[0].trim();
    if (beforeColon.length >= 3 && beforeColon !== item) push(beforeColon);
    // Strip trailing season suffixes so base title also gets queried if needed
    const stripped = item
      .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (stripped.length >= 3 && stripped !== item) push(stripped);
  }
  return out.slice(0, 5);
}

function tokenJaccard(a, b) {
  const ta = new Set(normalizeAnifoxTitle(a).split(" ").filter(Boolean));
  const tb = new Set(normalizeAnifoxTitle(b).split(" ").filter(Boolean));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

export function pickBestAnifoxCatalogTitle(candidates, { title, english, titles = [], format = "", year = "" }) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const queries = [title, english, ...(Array.isArray(titles) ? titles : [])]
    .map((v) => String(v || "").trim())
    .filter(Boolean);
  if (!queries.length) return null;

  const targetSeason = queries.map(extractSeasonMarker).find((n) => n !== null) ?? null;
  const wantMovie = String(format || "").toUpperCase() === "MOVIE" || queries.some(isMovieOrSpecialTitle);
  const targetYear = Number(year) || 0;

  let best = null;
  let bestScore = 0;

  for (const row of candidates) {
    const candTitles = [row?.title, row?.title_en, row?.title_native]
      .map((v) => String(v || "").trim())
      .filter(Boolean);
    if (!candTitles.length || !row?.provider_title_id) continue;

    let score = 0;
    for (const q of queries) {
      const nq = normalizeAnifoxTitle(q);
      for (const ct of candTitles) {
        const nc = normalizeAnifoxTitle(ct);
        if (!nq || !nc) continue;
        if (nq === nc) {
          score = Math.max(score, 1.0);
        } else {
          const jac = tokenJaccard(nq, nc);
          score = Math.max(score, jac);
          if (nc.includes(nq) || nq.includes(nc)) {
            const lenRatio = Math.min(nq.length, nc.length) / Math.max(nq.length, nc.length);
            score = Math.max(score, 0.55 + 0.35 * lenRatio);
          }
        }
      }
    }

    // Penalize English-dubbed duplicates like "One Piece Eng"
    const mainTitle = String(row.title || "");
    if (/\beng\b$/i.test(normalizeAnifoxTitle(mainTitle))) {
      score -= 0.25;
    }

    // Season alignment
    const candSeason = extractSeasonMarker(mainTitle);
    if (targetSeason && targetSeason > 1) {
      if (candSeason === targetSeason) score += 0.14;
      else if (candSeason !== targetSeason) score -= 0.28;
    } else if (!targetSeason) {
      if (candSeason && candSeason > 1) score -= 0.25;
    }

    // Movie/OVA vs TV alignment
    const candIsMovie = String(row?.media_type || "") === "2" || isMovieOrSpecialTitle(mainTitle);
    if (!wantMovie && candIsMovie) score -= 0.28;
    if (wantMovie && candIsMovie) score += 0.12;

    // Gentle release-year boost when exact year matches
    const candYear = Number(row?.release_year) || 0;
    if (targetYear > 1950 && candYear > 1950) {
      if (candYear === targetYear) score += 0.06;
      else if (Math.abs(candYear - targetYear) >= 4 && !targetSeason) score -= 0.06;
    }

    if (score > bestScore) {
      bestScore = score;
      best = row;
    }
  }

  return bestScore >= 0.55 ? { row: best, score: bestScore } : null;
}

export function normalizeAnifoxQuality(raw) {
  const q = String(raw || "").toLowerCase();
  if (/(?:2160|4k|1080|fhd)/i.test(q)) return "1080p";
  if (/(?:720|hd)/i.test(q)) return "720p";
  if (/(?:480|sd)/i.test(q)) return "480p";
  if (/(?:360|low|ld)/i.test(q)) return "360p";
  return "720p";
}

export function classifyAnifoxHost(pageUrl) {
  const url = String(pageUrl || "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const lower = url.toLowerCase();
  if (/yandex\.(?:com|ru)|yadi\.sk|mega(?:\.co)?\.nz|ok\.ru|voe\.sx|cybervynx|dsvplay/i.test(lower)) {
    return null;
  }
  if (/archive\.org\/download\/.*\.(?:mp4|mkv|webm)/i.test(lower)) return "archive";
  if (lower.includes("mediafire.com") && !/\/\/download\d*\.mediafire\.com\//i.test(lower)) return "mediafire";
  if (lower.includes("mp4upload.com") && !/\.mp4(?:[?#]|$)/i.test(lower)) return "mp4upload";
  if (lower.includes("uqload.is") || lower.includes("uqload.co") || lower.includes("uqload.com")) return "uqload";
  if (/\.(?:mp4|mkv|webm)(?:[?#]|$)/i.test(lower)) return "direct_mp4";
  return null;
}

export function extractAvailableAnifoxQualities(servers) {
  const counts = {};
  if (!Array.isArray(servers)) return counts;
  for (const s of servers) {
    const status = String(s?.availability_status || "").toLowerCase();
    if (status === "dead" || status === "unsupported") continue;
    const url = String(s?.page_url || s?.url || "").trim();
    const hostType = classifyAnifoxHost(url);
    if (!hostType) continue;
    const q = normalizeAnifoxQuality(s?.quality || s?.server_name || "");
    counts[q] = (counts[q] || 0) + 1;
  }
  return counts;
}

export function rankAnifoxServersForQuality(servers, preferredQuality) {
  if (!Array.isArray(servers) || !servers.length) return [];
  const targetQ = preferredQuality ? normalizeAnifoxQuality(preferredQuality) : null;
  const seen = new Set();
  const matched = [];
  const fallback = [];

  for (const s of servers) {
    const status = String(s?.availability_status || "").toLowerCase();
    if (status === "dead" || status === "unsupported") continue;
    const url = String(s?.page_url || s?.url || "").trim();
    const hostType = classifyAnifoxHost(url);
    if (!hostType || seen.has(url)) continue;
    seen.add(url);
    const quality = normalizeAnifoxQuality(s?.quality || s?.server_name || "");
    const priority = HOST_PRIORITY[hostType] || 0;
    const entry = {
      url,
      hostType,
      quality,
      priority,
      serverName: String(s?.server_name || hostType),
    };
    if (!targetQ || quality === targetQ) matched.push(entry);
    else fallback.push(entry);
  }

  const sortFn = (a, b) => b.priority - a.priority;
  matched.sort(sortFn);
  if (matched.length > 0) return matched;
  // Only fall back to nearest quality if requested quality had zero supported hosts
  fallback.sort(sortFn);
  return fallback;
}

export function parseMp4UploadDirectUrl(html) {
  const text = String(html || "");
  const m1 = text.match(/src\s*:\s*["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
  if (m1?.[1]) return m1[1];
  const m2 = text.match(/(https?:\/\/[a-z0-9.-]+\.mp4upload\.com(?::\d+)?\/d\/[^"'\s<>]+)/i);
  if (m2?.[1]) return m2[1];
  return null;
}

export function parseMediafireKey(pageUrl) {
  const m = String(pageUrl || "").match(/mediafire\.com\/(?:file|download|view)\/([a-z0-9]{8,24})/i);
  return m?.[1] || null;
}

export function parseMediafireDirectUrl(html) {
  const text = String(html || "");
  const direct = text.match(/https?:\/\/download\d*\.mediafire\.com\/[^"'\s<>]+/i)?.[0];
  if (direct) return direct;
  const btn = text.match(/id="downloadButton"[^>]*href="(https?:\/\/[^"]+)"/i)?.[1];
  if (btn && !btn.includes("mediafire.com/file")) return btn;
  const scrambled = text.match(/data-scrambled-url="([^"]+)"/i)?.[1];
  if (scrambled) {
    try {
      const decoded = typeof atob === "function"
        ? atob(scrambled)
        : Buffer.from(scrambled, "base64").toString("utf8");
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch {}
  }
  return null;
}

export function parseUqloadDirectUrl(html) {
  const text = String(html || "");
  const m1 = text.match(/sources\s*:\s*\[\s*["'](https?:\/\/[^"']+\.(?:mp4|m3u8)[^"']*)["']/i);
  if (m1?.[1]) return m1[1];
  const m2 = text.match(/["'](https?:\/\/[^"']+\/v\.mp4[^"']*)["']/i);
  if (m2?.[1]) return m2[1];
  return null;
}
