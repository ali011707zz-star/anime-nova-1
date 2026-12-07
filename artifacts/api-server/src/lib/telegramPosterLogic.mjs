// Pure helper utilities for automatic poster discovery, Arabic title normalization,
// and HTML/metadata poster extraction.

export function normalizePosterSearchKey(raw) {
  return String(raw || "")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SEASON_OR_NOISE_PATTERNS = [
  /\b(?:season|series|part)\s*\d{1,2}\b/gi,
  /\b(?:s\d{1,2}(?:\s*e\d{1,4})?|ep?\s*\d{1,4})\b/gi,
  /(?:^|\s)الموسم\s*(?:ال)?(?:اول|الأول|ثاني|الثاني|ثالث|الثالث|رابع|الرابع|خامس|الخامس|سادس|السادس|سابع|السابع|ثامن|الثامن|تاسع|التاسع|عاشر|العاشر|\d{1,2})(?=\s|$)/gi,
  /(?:^|\s)الموسم(?:الاول|الأول|الثاني|الثالث|الرابع|الخامس)(?=\s|$)/gi,
  /(?:^|\s)الجزء\s*(?:ال)?(?:اول|الأول|ثاني|الثاني|ثالث|الثالث|رابع|الرابع|خامس|الخامس|\d{1,2})(?=\s|$)/gi,
  /(?:^|\s)سيزون\s*\d{1,2}(?=\s|$)/gi,
  /(?:^|\s)(?:مدبلج\s*عربي|مدبلج|مترجم\s*عربي|مترجم|اون\s*لاين|أونلاين|كامل|بجودة\s*عالية)(?=\s|$)/gi,
  /(?:^|\s)الحلقة\s*\d{1,4}(?=\s|$)/gi,
];

export function stripSeasonAndNoiseForPoster(raw) {
  let s = String(raw || "")
    .replace(/#[^\s|]+/g, " ")
    .replace(/\|/g, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  for (const rx of SEASON_OR_NOISE_PATTERNS) {
    s = s.replace(rx, " ");
  }
  return s.replace(/^[\s\-:–—|]+|[\s\-:–—|]+$/g, "").replace(/\s+/g, " ").trim();
}

export function buildPosterSearchQueries(title, titleEn = null) {
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const clean = String(val || "").replace(/\s+/g, " ").trim();
    if (clean.length < 2) return;
    const key = normalizePosterSearchKey(clean);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  const strippedAr = stripSeasonAndNoiseForPoster(title);
  push(strippedAr);
  push(title);

  if (titleEn) {
    push(stripSeasonAndNoiseForPoster(titleEn));
    push(titleEn);
  }

  if (strippedAr && /[\u0600-\u06FF]/.test(strippedAr)) {
    const normSpace = normalizePosterSearchKey(strippedAr);
    if (normSpace && !out.some((x) => x === normSpace)) {
      out.push(normSpace);
    }
  }

  return out;
}

const STOP_WORDS = new Set(["في", "من", "الي", "على", "عن", "مع", "و", "the", "a", "an", "of", "in", "to", "and"]);

export function scorePosterTitleMatch(query, candidateTitle) {
  const qNorm = normalizePosterSearchKey(stripSeasonAndNoiseForPoster(query) || query);
  const cNorm = normalizePosterSearchKey(stripSeasonAndNoiseForPoster(candidateTitle) || candidateTitle);
  if (!qNorm || !cNorm) return 0;
  if (qNorm === cNorm) return 100;

  const qRawNorm = normalizePosterSearchKey(query);
  const cRawNorm = normalizePosterSearchKey(candidateTitle);
  if (qRawNorm && qRawNorm === cRawNorm) return 100;

  if (qNorm.length >= 4 && cNorm.length >= 4) {
    if (cNorm.startsWith(qNorm) || qNorm.startsWith(cNorm)) return 90;
    if (cNorm.includes(qNorm) || qNorm.includes(cNorm)) {
      const ratio = Math.min(qNorm.length, cNorm.length) / Math.max(qNorm.length, cNorm.length);
      if (ratio >= 0.45) return Math.round(70 + ratio * 20);
    }
  }

  const qTokens = qNorm.split(" ").filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const cTokens = cNorm.split(" ").filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  if (qTokens.length === 0 || cTokens.length === 0) return 0;

  const cSet = new Set(cTokens);
  let shared = 0;
  for (const t of qTokens) {
    if (cSet.has(t)) shared += 1;
  }
  if (shared === 0) return 0;
  const minRatio = shared / Math.min(qTokens.length, cTokens.length);
  const jaccard = shared / (qTokens.length + cTokens.length - shared);
  if (qTokens.length === 1 && shared === 1 && cTokens.length <= 2) return 78;
  if (shared >= 2 && minRatio >= 0.66) return Math.round(60 + jaccard * 30);
  if (minRatio >= 0.85) return 75;
  return 0;
}

function isLikelyGenericSiteLogo(url) {
  const u = String(url || "").toLowerCase();
  if (!u || !/^https?:\/\//i.test(u)) return true;
  if (u.startsWith("data:")) return true;
  if (/(?:favicon|site-icon|cropped-logo|logo[_-]|\/logo\.|f9063b0f\.png|placeholder|no-poster|blank\.)/i.test(u)) {
    return true;
  }
  return false;
}

function resolveRelativeUrl(raw, baseUrl) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    return new URL(s, baseUrl || undefined).toString();
  } catch {
    return /^https?:\/\//i.test(s) ? s : "";
  }
}

export function extractBestPosterFromHtml(html, baseUrl = "") {
  const src = String(html || "");
  if (!src) return null;

  const candidates = [];

  const posterBlockMatch = src.match(/<div[^>]+class=["'][^"']*\bposter\b[^"']*["'][^>]*>([\s\S]{0,1200}?)<\/div>/i);
  if (posterBlockMatch) {
    const imgBlock = posterBlockMatch[1];
    const attrs = [
      imgBlock.match(/\bdata-lazy-src=["']([^"']+)["']/i)?.[1],
      imgBlock.match(/\bdata-src=["']([^"']+)["']/i)?.[1],
      imgBlock.match(/\bsrc=["']([^"']+)["']/i)?.[1],
    ];
    for (const a of attrs) {
      if (a) candidates.push({ url: resolveRelativeUrl(a, baseUrl), prio: 100 });
    }
  }

  const ogSecure =
    src.match(/<meta[^>]+property=["']og:image:secure_url["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    src.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image:secure_url["']/i)?.[1];
  if (ogSecure) candidates.push({ url: resolveRelativeUrl(ogSecure, baseUrl), prio: 95 });

  const ogMatches = [
    ...src.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi),
    ...src.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/gi),
  ];
  ogMatches.forEach((m, idx) => {
    const u = resolveRelativeUrl(m[1], baseUrl);
    if (!u) return;
    const isTopBackdrop = idx < 2 && /image\.tmdb\.org\/t\/p\/w780\//i.test(u);
    candidates.push({ url: u, prio: isTopBackdrop ? 35 : 85 });
  });

  const twImg =
    src.match(/<meta[^>]+(?:name|property)=["']twitter:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    src.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']twitter:image["']/i)?.[1];
  if (twImg) candidates.push({ url: resolveRelativeUrl(twImg, baseUrl), prio: 70 });

  candidates.sort((a, b) => b.prio - a.prio);
  for (const c of candidates) {
    if (!c.url) continue;
    if (isLikelyGenericSiteLogo(c.url)) continue;
    return c.url;
  }
  return null;
}

export function extractParentShowUrlFromHtml(html, baseUrl = "") {
  const src = String(html || "");
  if (!src) return null;

  const allLink = src.match(/<a[^>]+href=["']([^"']+)["'][^>]*>[^<]*(?:<i[^>]*><\/i>\s*)?<span>\s*ALL\s*<\/span>/i)?.[1];
  if (allLink) {
    const u = resolveRelativeUrl(allLink, baseUrl);
    if (u) return u;
  }

  const tvLink = src.match(/<a[^>]+href=["'](https?:\/\/[^"']+\/(?:tvshows|series|anime|cartoon)\/[^"'#?]+\/?)["']/i)?.[1];
  if (tvLink) return tvLink;

  return null;
}

export function normalizeResolvedPosterUrl(rawUrl, publicBase = "https://anime-nova.top") {
  const s = String(rawUrl || "").trim();
  if (!s || !/^https?:\/\//i.test(s)) return null;
  if (/\/favicon\.ico(?:\?|$)/i.test(s)) return null;

  const tmdbMatch = s.match(
    /^https?:\/\/image\.tmdb\.org\/t\/p\/(?:w\d+|original)\/([A-Za-z0-9_-]+\.(?:jpe?g|png|webp))(?:\?[^#]*)?(?:#.*)?$/i
  );
  if (tmdbMatch) {
    return `${publicBase.replace(/\/+$/, "")}/api/source-catalog/tmdb-poster/w342/${tmdbMatch[1]}`;
  }
  return s;
}
