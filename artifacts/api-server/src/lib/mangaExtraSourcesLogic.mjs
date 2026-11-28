// Pure, zero-dependency parsing, safety filtering, and cross-source merging
// for Team X (https://olympustaff.com) and MangaTuk (https://api.mangatuk.com/api).

export const TEAMX_BASE = "https://olympustaff.com";
export const MANGATUK_API_BASE = "https://api.mangatuk.com/api";
export const MANGATUK_SITE_BASE = "https://mangatuk.com";

const BLOCKED_GENRE_TOKENS = new Set([
  "adult",
  "mature",
  "smut",
  "hentai",
  "ecchi",
  "yaoi",
  "yuri",
  "nsfw",
  "erotica",
  "pornographic",
  "bl",
  "gl",
  "boys love",
  "girls love",
  "boy's love",
  "girl's love",
  "shounen ai",
  "shonen ai",
  "shoujo ai",
  "shojo ai",
  "18+",
  "+18",
  "r18",
  "r-18",
  "بالغ",
  "بالغين",
  "للبالغين",
  "ناضج",
  "إيتشي",
  "ايتشي",
  "هنتاي",
  "هينتاي",
  "ياوي",
  "يوري",
  "شذوذ",
  "مثلي",
  "مثليين",
  "حب الاولاد",
  "حب الأولاد",
  "حب الفتيات",
  "بويز لوف",
  "غيرلز لوف",
  "سمات",
  "إيروتيكا",
  "ايروتيكا",
]);

const BLOCKED_TEXT_PATTERNS = [
  /\b(?:hentai|smut|yaoi|yuri|ecchi|nsfw|erotica|pornographic|boys['’]?\s*love|girls['’]?\s*love|shou?nen[\s-]*ai|shou?jo[\s-]*ai|r-?18)\b/i,
  /(?:^|[\s(\[\{\-])(?:18\+|\+18)(?=$|[\s)\]\},.!])/i,
  /(?:للبالغين|هنتاي|هينتاي|ياوي|يوري|إيتشي|ايتشي|شذوذ|حب\s+الأولاد|حب\s+الاولاد|حب\s+الفتيات|بويز\s+لوف)/i,
];

export function decodeHtmlEntities(input) {
  return String(input || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&laquo;/gi, "«")
    .replace(/&raquo;/gi, "»");
}

export function stripHtmlTags(html) {
  return decodeHtmlEntities(
    String(html || "")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isValidHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function isSafeProxyImageUrl(rawUrl) {
  if (!isValidHttpUrl(rawUrl)) return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return false;
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host === "0.0.0.0" ||
      host === "::" ||
      host === "::1"
    ) {
      return false;
    }
    // Block IPv6 private / link-local / loopback / v4-mapped
    if (host.includes(":")) {
      if (
        host.startsWith("fe80:") ||
        host.startsWith("fc") ||
        host.startsWith("fd") ||
        host.startsWith("::ffff:")
      ) {
        return false;
      }
      return false; // Image CDNs use domain names, not raw IPv6 literals
    }
    // Block IPv4 loopback, private, link-local, metadata, CGNAT
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function sanitizeSlugSegment(raw) {
  const s = String(raw || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!s || s.includes("..") || /[\\/?#\r\n\t\0]/.test(s)) return "";
  return s;
}

export function stripTeamXThumbnail(url) {
  const s = String(url || "").trim();
  if (!isValidHttpUrl(s)) return "";
  return s.replace(/\/thumbnail_([^/?#]+)$/, "/$1");
}

export function normalizeMangaMatchTitle(input) {
  if (typeof input !== "string") return "";
  return input
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

export function isAdultOrBlockedManga(meta) {
  if (!meta || typeof meta !== "object") return false;
  if (meta.hasAdultChapters === true || meta.isAdult === true) return true;
  if (meta.latestChapter && meta.latestChapter.isAdult === true) return true;

  const genres = Array.isArray(meta.genres)
    ? meta.genres
    : Array.isArray(meta.genreNames)
      ? meta.genreNames
      : [];
  for (const g of genres) {
    const raw = typeof g === "string" ? g : String(g?.name || "");
    const clean = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!clean) continue;
    if (BLOCKED_GENRE_TOKENS.has(clean)) return true;
    for (const pat of BLOCKED_TEXT_PATTERNS) {
      if (pat.test(clean)) return true;
    }
  }

  const titlePool = [meta.title, meta.arabicTitle, meta.englishTitle, meta.associatedNames]
    .filter((v) => typeof v === "string" && v.trim())
    .join(" ");
  if (titlePool) {
    for (const pat of BLOCKED_TEXT_PATTERNS) {
      if (pat.test(titlePool)) return true;
    }
  }
  return false;
}

export function extractArabicTitleFromAssociatedNames(associatedNames, fallbackTitle = "") {
  const fb = String(fallbackTitle || "").trim();
  if (/[\u0600-\u06FF]/.test(fb)) return fb;
  const lines = String(associatedNames || "")
    .split(/[\r\n،,|/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const arLine = lines.find((line) => /[\u0600-\u06FF]/.test(line));
  return arLine || "";
}

export function classifyTeamXType(typeText) {
  const t = String(typeText || "").trim();
  if (/مانجا|manga/i.test(t) && !/مانهوا|manhwa|مانها|manhua/i.test(t)) {
    return { source: "manga", typeLabel: "مانجا", countryOfOrigin: "JP" };
  }
  if (/مانها|صيني|manhua/i.test(t)) {
    return { source: "manhwa", typeLabel: "مانها", countryOfOrigin: "CN" };
  }
  return { source: "manhwa", typeLabel: "مانهوا", countryOfOrigin: "KR" };
}

export function mapTeamXStatus(statusText) {
  const s = String(statusText || "").trim();
  if (/مكتمل|منتهي|completed/i.test(s)) {
    return { status: "FINISHED", statusAr: "مكتمل" };
  }
  if (/متوقف|متروك|موسم\s*منتهي|hiatus|dropped|cancelled/i.test(s)) {
    return { status: "HIATUS", statusAr: "متوقف" };
  }
  if (/قادم|قريب|upcoming/i.test(s)) {
    return { status: "NOT_YET_RELEASED", statusAr: "قريباً" };
  }
  return { status: "RELEASING", statusAr: "مستمر" };
}

export function mapMangaTukStatus(statusText) {
  const s = String(statusText || "").trim().toLowerCase();
  if (s === "completed" || s === "finished") {
    return { status: "FINISHED", statusAr: "مكتمل" };
  }
  if (s === "hiatus" || s === "cancelled" || s === "dropped") {
    return { status: "HIATUS", statusAr: "متوقف" };
  }
  return { status: "RELEASING", statusAr: "مستمر" };
}

export function mapMangaTukType(typeText) {
  const t = String(typeText || "").trim().toLowerCase();
  if (t === "manga") {
    return { source: "manga", typeLabel: "مانجا", countryOfOrigin: "JP" };
  }
  if (t === "manhua") {
    return { source: "manhwa", typeLabel: "مانها", countryOfOrigin: "CN" };
  }
  return { source: "manhwa", typeLabel: "مانهوا", countryOfOrigin: "KR" };
}

function extractSlugFromTeamXUrl(href) {
  const m = String(href || "").match(/\/series\/([^/?#"'<>]+)/i);
  if (!m) return "";
  try {
    return sanitizeSlugSegment(decodeURIComponent(m[1]));
  } catch {
    return sanitizeSlugSegment(m[1]);
  }
}

function getBodySlice(html) {
  const raw = String(html || "");
  const idx = raw.search(/<body\b/i);
  return idx >= 0 ? raw.slice(idx) : raw;
}

export function parseTeamXSeriesCards(html, requestedSource) {
  const body = getBodySlice(html);
  const items = [];
  const seen = new Set();

  const listStart = body.indexOf('class="listupd"');
  const slice = listStart >= 0 ? body.slice(listStart) : body;
  const blocks = slice.split(/<div\s+class="bsx">/i).slice(1);

  for (const block of blocks) {
    const chunk = block.slice(0, 4000);
    const aMatch = chunk.match(/<a\s+[^>]*href=["']([^"']+\/series\/[^"']+)["'][^>]*>/i);
    if (!aMatch) continue;
    const slug = extractSlugFromTeamXUrl(aMatch[1]);
    if (!slug || seen.has(slug)) continue;

    const titleAttrMatch = aMatch[0].match(/title=["']([^"']+)["']/i);
    const ttMatch = chunk.match(/<div\s+class="tt[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const rawTitle = decodeHtmlEntities((ttMatch?.[1] || titleAttrMatch?.[1] || slug)).replace(/\s+/g, " ").trim();
    if (!rawTitle) continue;

    const statusMatch = chunk.match(/<span\s+class="status"[^>]*>([\s\S]*?)<\/span>/i);
    const typeMatch = chunk.match(/<span\s+class="type"[^>]*>([\s\S]*?)<\/span>/i);
    const imgMatch = chunk.match(/<img[^>]+src=["']([^"']+)["']/i);

    const typeInfo = classifyTeamXType(typeMatch?.[1] || "");
    if (requestedSource && typeInfo.source !== requestedSource) continue;

    const poster = stripTeamXThumbnail(imgMatch?.[1] || "");
    const { status, statusAr } = mapTeamXStatus(statusMatch?.[1] || "");

    if (isAdultOrBlockedManga({ title: rawTitle })) continue;
    seen.add(slug);

    const hasArabic = /[\u0600-\u06FF]/.test(rawTitle);
    items.push({
      id: `tx--${slug}`,
      slug,
      source: typeInfo.source,
      provider: "teamx",
      sourceUrl: `${TEAMX_BASE}/series/${encodeURIComponent(slug)}`,
      title: rawTitle,
      arabicTitle: hasArabic ? rawTitle : "",
      englishTitle: rawTitle,
      poster,
      coverImage: { extraLarge: poster, large: poster },
      status,
      statusAr,
      averageScore: 86,
      scoreText: "8.6",
      chapters: null,
      latestChapter: null,
      latestChapterSlug: "",
      latestChapterDate: null,
      updatedAt: null,
      genres: [],
      countryOfOrigin: typeInfo.countryOfOrigin,
      typeLabel: typeInfo.typeLabel,
    });
  }

  const hasNextPage = /rel=["']next["']/i.test(body);
  return { items, hasNextPage };
}

export function parseTeamXSearchCards(html, requestedSource) {
  const body = getBodySlice(html);
  const items = [];
  const seen = new Set();

  const cardRegex = /<a\s+[^>]*href=["']([^"']+\/series\/[^"']+)["'][^>]*class=["'][^"']*tx-card[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = cardRegex.exec(body)) !== null) {
    const slug = extractSlugFromTeamXUrl(m[1]);
    if (!slug || seen.has(slug)) continue;
    const inner = m[2];
    const titleMatch = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const imgMatch = inner.match(/<img[^>]+src=["']([^"']+)["']/i);
    const typeMatch = inner.match(/<span\s+class="tx-type"[^>]*>([\s\S]*?)<\/span>/i);
    const badgeMatch = inner.match(/<span\s+class="tx-badge"[^>]*>([\s\S]*?)<\/span>/i);

    const rawTitle = stripHtmlTags(titleMatch?.[1] || slug);
    if (!rawTitle || isAdultOrBlockedManga({ title: rawTitle })) continue;

    const typeInfo = classifyTeamXType(typeMatch?.[1] || "");
    if (requestedSource && typeInfo.source !== requestedSource) continue;

    const chNumMatch = String(badgeMatch?.[1] || "").match(/(\d+(?:\.\d+)?)/);
    const chNum = chNumMatch ? parseFloat(chNumMatch[1]) : null;
    const poster = stripTeamXThumbnail(imgMatch?.[1] || "");
    seen.add(slug);

    const hasArabic = /[\u0600-\u06FF]/.test(rawTitle);
    items.push({
      id: `tx--${slug}`,
      slug,
      source: typeInfo.source,
      provider: "teamx",
      sourceUrl: `${TEAMX_BASE}/series/${encodeURIComponent(slug)}`,
      title: rawTitle,
      arabicTitle: hasArabic ? rawTitle : "",
      englishTitle: rawTitle,
      poster,
      coverImage: { extraLarge: poster, large: poster },
      status: "RELEASING",
      statusAr: "مستمر",
      averageScore: 86,
      scoreText: "8.6",
      chapters: chNum && Number.isFinite(chNum) ? Math.round(chNum) : null,
      latestChapter: chNum && Number.isFinite(chNum) ? chNum : null,
      latestChapterSlug: "",
      latestChapterDate: null,
      updatedAt: null,
      genres: [],
      countryOfOrigin: typeInfo.countryOfOrigin,
      typeLabel: typeInfo.typeLabel,
    });
  }

  return items;
}

export function parseTeamXLatestBoxes(html) {
  const body = getBodySlice(html);
  const items = [];
  const seen = new Set();

  const lcIdx = body.indexOf('class="last-chapter"');
  const slice = lcIdx >= 0 ? body.slice(lcIdx) : body;
  const blocks = slice.split(/<div\s+class="uta">/i).slice(1);

  for (const block of blocks) {
    const chunk = block.slice(0, 12000);
    const seriesHrefMatch = chunk.match(/<div\s+class="imgu"[^>]*>[\s\S]*?<a\s+[^>]*href=["']([^"']+\/series\/[^"']+)["']/i);
    if (!seriesHrefMatch) continue;
    const slug = extractSlugFromTeamXUrl(seriesHrefMatch[1]);
    if (!slug || seen.has(slug)) continue;

    const imgMatch = chunk.match(/<div\s+class="imgu"[^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']/i);
    const titleMatch = chunk.match(/<div\s+class="info"[^>]*>[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const rawTitle = stripHtmlTags(titleMatch?.[1] || slug);
    if (!rawTitle || isAdultOrBlockedManga({ title: rawTitle })) continue;

    const ulMatch = chunk.match(/<ul[^>]*>([\s\S]*?)<\/ul>/i);
    const ulHtml = ulMatch ? ulMatch[1] : "";
    const liMatches = ulHtml.match(/<li[^>]*>[\s\S]*?<\/li>/gi) || [];

    let latestChapter = null;
    let latestChapterSlug = "";
    for (const li of liMatches) {
      // Skip locked / coin / VIP chapters
      if (/fa-lock|class=["'][^"']*locked/i.test(li)) continue;
      const aMatch = li.match(/<a\s+[^>]*href=["']([^"']+\/series\/[^"']+\/([^"'/?#]+))["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!aMatch) continue;
      const chSlug = sanitizeSlugSegment(aMatch[2]);
      const chText = stripHtmlTags(aMatch[3]);
      const numMatch = chText.match(/(\d+(?:\.\d+)?)/) || chSlug.match(/(\d+(?:\.\d+)?)/);
      const num = numMatch ? parseFloat(numMatch[1]) : NaN;
      if (Number.isFinite(num) && num > 0 && chSlug) {
        latestChapter = num;
        latestChapterSlug = chSlug;
        break;
      }
    }

    if (latestChapter == null) continue;

    const poster = stripTeamXThumbnail(imgMatch?.[1] || "");
    const hasArabic = /[\u0600-\u06FF]/.test(rawTitle);
    seen.add(slug);

    items.push({
      id: `tx--${slug}`,
      slug,
      source: "manhwa",
      provider: "teamx",
      typeLabel: "مانهوا",
      title: rawTitle,
      arabicTitle: hasArabic ? rawTitle : "",
      englishTitle: rawTitle,
      poster,
      description: "",
      latestChapter,
      latestChapterSlug,
      latestChapterLabel: `الفصل ${latestChapter}`,
      updatedAt: null,
      scoreText: "8.6",
      statusAr: "مستمر",
      genres: [],
    });
  }

  return items;
}

export function parseTeamXChapterCardsFromHtml(html, slug) {
  const body = getBodySlice(html);
  const chapters = [];
  const seen = new Set();

  const cardRegex = /<div\s+class="chapter-card"([^>]*)>([\s\S]*?)(?=<div\s+class="chapter-card"|<\/div>\s*<\/div>\s*<nav|<nav\b|<div\s+class="pagination|$)/gi;
  let m;
  while ((m = cardRegex.exec(body)) !== null) {
    const attrs = m[1] || "";
    const inner = m[2] || "";
    if (/class=["'][^"']*locked|fa-lock/i.test(inner)) continue;

    const linkMatch = inner.match(/<a\s+[^>]*href=["']([^"']+\/series\/[^"']+\/([^"'/?#]+))["']/i);
    if (!linkMatch) continue;
    const chSlug = sanitizeSlugSegment(linkMatch[2]);
    if (!chSlug || seen.has(chSlug)) continue;

    const dataNum = attrs.match(/data-number=["']([^"']+)["']/i)?.[1];
    const dataDate = attrs.match(/data-date=["'](\d+)["']/i)?.[1];
    const titleMatch = inner.match(/<div\s+class="chapter-title"[^>]*>([\s\S]*?)<\/div>/i);
    const chExtraTitle = stripHtmlTags(titleMatch?.[1] || "");

    const numVal = parseFloat(String(dataNum || chSlug.match(/(\d+(?:\.\d+)?)/)?.[1] || "0"));
    const numStr = Number.isFinite(numVal) && numVal > 0 ? String(numVal) : chSlug;
    const dateSec = dataDate ? parseInt(dataDate, 10) : 0;
    const isoDate = Number.isFinite(dateSec) && dateSec > 100000 ? new Date(dateSec * 1000).toISOString() : undefined;

    seen.add(chSlug);
    chapters.push({
      id: chSlug,
      number: Number.isFinite(numVal) ? numVal : 0,
      numberStr: numStr,
      slug: chSlug,
      title: chExtraTitle && !/^الفصل\s*\d+/i.test(chExtraTitle)
        ? `الفصل ${numStr} — ${chExtraTitle}`
        : `الفصل ${numStr}`,
      url: `${TEAMX_BASE}/series/${encodeURIComponent(slug)}/${encodeURIComponent(chSlug)}`,
      createdAt: isoDate,
      date: isoDate ? isoDate.slice(0, 10) : undefined,
    });
  }

  let lastPage = 1;
  const pageLinkRegex = /class="page-link"[^>]*href=["'][^"']*[?&]page=(\d+)["']/gi;
  let pm;
  while ((pm = pageLinkRegex.exec(body)) !== null) {
    const p = parseInt(pm[1], 10);
    if (Number.isFinite(p) && p > lastPage) lastPage = p;
  }

  return { chapters, lastPage };
}

export function parseTeamXDetailPage(html, slug) {
  const body = getBodySlice(html);

  const h1Match =
    body.match(/<div\s+class="author-info-title[^"]*"[^>]*>[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
    body.match(/<div\s+class="author-info-title[^"]*"[^>]*>[\s\S]*?<h6[^>]*>([\s\S]*?)<\/h6>/i);
  const rawTitle = stripHtmlTags(h1Match?.[1] || slug);

  const posterMatch =
    body.match(/<div\s+class="text-right"[^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']/i) ||
    String(html || "").match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  const poster = stripTeamXThumbnail(posterMatch?.[1] || "");

  const descMatch = body.match(/<div\s+class="review-content"[^>]*>([\s\S]*?)<\/div>/i);
  const description = stripHtmlTags(descMatch?.[1] || "");

  const genres = [];
  const genreRegex = /<a\s+[^>]*href=["'][^"']*\/series\?genre=[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let gm;
  while ((gm = genreRegex.exec(body)) !== null) {
    const g = stripHtmlTags(gm[1]);
    if (g && !genres.includes(g)) genres.push(g);
  }

  let typeText = "";
  let statusText = "";
  let author = "";
  const infoRegex = /<div\s+class="full-list-info"[^>]*>([\s\S]*?)<\/div>/gi;
  let im;
  while ((im = infoRegex.exec(body)) !== null) {
    const smalls = [...im[1].matchAll(/<small[^>]*>([\s\S]*?)<\/small>/gi)].map((x) => stripHtmlTags(x[1]));
    if (smalls.length < 2) continue;
    const label = smalls[0];
    const value = smalls[1];
    if (label.includes("النوع")) typeText = value;
    else if (label.includes("الحالة")) statusText = value;
    else if (label.includes("الرسام") || label.includes("المؤلف")) author = value;
  }

  const typeInfo = classifyTeamXType(typeText);
  const statusInfo = mapTeamXStatus(statusText);
  const { chapters, lastPage } = parseTeamXChapterCardsFromHtml(html, slug);

  return {
    slug,
    rawTitle,
    poster,
    description,
    genres,
    author,
    source: typeInfo.source,
    typeLabel: typeInfo.typeLabel,
    countryOfOrigin: typeInfo.countryOfOrigin,
    status: statusInfo.status,
    statusAr: statusInfo.statusAr,
    chapters,
    lastPage,
  };
}

export function parseTeamXChapterImages(html) {
  const body = getBodySlice(html);
  const idx = body.indexOf('class="image_list"');
  const slice = idx >= 0 ? body.slice(idx) : body;

  const endMarker = slice.search(/<(?:footer|section\s+class="[^"]*comment|div\s+id="comments)/i);
  const region = endMarker > 0 ? slice.slice(0, endMarker) : slice;

  const urls = [];
  const seen = new Set();
  const tagRegex = /<(?:img|canvas)\b[^>]+>/gi;
  let m;
  while ((m = tagRegex.exec(region)) !== null) {
    const tag = m[0];
    // Skip site logos / ad banners / UI icons
    if (/logo|avatar|default-chapter|banner|icon/i.test(tag)) continue;
    const srcMatch =
      tag.match(/\bdata-src=["']([^"']+)["']/i) ||
      tag.match(/\bsrc=["']([^"']+)["']/i);
    const rawUrl = decodeHtmlEntities(srcMatch?.[1] || "").trim();
    if (!isSafeProxyImageUrl(rawUrl)) continue;
    if (seen.has(rawUrl)) continue;
    seen.add(rawUrl);
    urls.push(rawUrl);
  }
  return urls;
}

export function isMangaTukChapterUnlocked(ch) {
  if (!ch || typeof ch !== "object") return false;
  if (ch.isAdult === true) return false;
  if (ch.coinAccess && ch.coinAccess.locked === true) return false;
  const coinVal = Number(ch.coinValue || 0);
  const kind = String(ch.coinAccess?.kind || "").toLowerCase();
  if (coinVal > 0 && kind !== "free") return false;
  return true;
}

export function pickLatestUnlockedMangaTukChapter(seriesDto) {
  const candidates = [];
  if (seriesDto?.latestChapter && typeof seriesDto.latestChapter === "object") {
    candidates.push(seriesDto.latestChapter);
  }
  if (Array.isArray(seriesDto?.recentChapters)) {
    for (const c of seriesDto.recentChapters) {
      if (c && typeof c === "object") candidates.push(c);
    }
  }
  const unlocked = candidates.filter(isMangaTukChapterUnlocked);
  if (unlocked.length === 0) return null;

  unlocked.sort((a, b) => {
    const na = parseFloat(String(a.number ?? 0));
    const nb = parseFloat(String(b.number ?? 0));
    if (Number.isFinite(nb) && Number.isFinite(na) && nb !== na) return nb - na;
    const ta = Date.parse(String(a.publishedAt || a.createdAt || "")) || 0;
    const tb = Date.parse(String(b.publishedAt || b.createdAt || "")) || 0;
    return tb - ta;
  });
  return unlocked[0];
}

export function normalizeMangaTukCatalogItem(dto) {
  if (!dto || typeof dto !== "object") return null;
  if (isAdultOrBlockedManga(dto)) return null;

  const seriesId = sanitizeSlugSegment(dto.id);
  if (!seriesId) return null;

  const typeInfo = mapMangaTukType(dto.type);
  const statusInfo = mapMangaTukStatus(dto.status);
  const rawTitle = String(dto.title || dto.slug || seriesId).trim();
  if (!rawTitle) return null;

  const arFromAssoc = extractArabicTitleFromAssociatedNames(dto.associatedNames, rawTitle);
  const poster = isValidHttpUrl(dto.coverImage) ? String(dto.coverImage).trim() : "";
  const ratingVal = Number(dto.ratingAvg || 0);
  const scoreText = ratingVal > 0 ? ratingVal.toFixed(1) : "8.6";
  const averageScore = ratingVal > 0 ? Math.round(ratingVal * 10) : 86;

  const latestUnlocked = pickLatestUnlockedMangaTukChapter(dto);
  const latestChNum = latestUnlocked?.number != null ? parseFloat(String(latestUnlocked.number)) : null;
  const validLatestCh = latestChNum != null && Number.isFinite(latestChNum) && latestChNum > 0 ? latestChNum : null;
  const latestChSlug = latestUnlocked?.id ? String(latestUnlocked.id) : "";
  const updatedAt = String(latestUnlocked?.publishedAt || dto.updatedAt || "").trim() || null;

  const genres = Array.isArray(dto.genreNames)
    ? dto.genreNames.map((g) => String(g || "").trim()).filter(Boolean)
    : Array.isArray(dto.genres)
      ? dto.genres.map((g) => String(typeof g === "string" ? g : g?.name || "").trim()).filter(Boolean)
      : [];

  return {
    id: `mt--${seriesId}`,
    slug: seriesId,
    source: typeInfo.source,
    provider: "mangatuk",
    sourceUrl: dto.slug ? `${MANGATUK_SITE_BASE}/series/${encodeURIComponent(String(dto.slug))}` : MANGATUK_SITE_BASE,
    title: arFromAssoc || rawTitle,
    arabicTitle: arFromAssoc || "",
    englishTitle: rawTitle,
    description: stripHtmlTags(dto.description || ""),
    poster,
    coverImage: { extraLarge: poster, large: poster },
    status: statusInfo.status,
    statusAr: statusInfo.statusAr,
    averageScore,
    scoreText,
    chapters: Number(dto.chapterCount) || (validLatestCh ? Math.round(validLatestCh) : null),
    latestChapter: validLatestCh,
    latestChapterSlug: latestChSlug,
    latestChapterDate: updatedAt,
    updatedAt,
    genres,
    countryOfOrigin: typeInfo.countryOfOrigin,
    typeLabel: typeInfo.typeLabel,
  };
}

export function normalizeMangaTukChapters(chaptersArr, seriesSlug) {
  if (!Array.isArray(chaptersArr)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < chaptersArr.length; i++) {
    const ch = chaptersArr[i];
    if (!isMangaTukChapterUnlocked(ch)) continue;
    const chId = sanitizeSlugSegment(ch.id);
    if (!chId || seen.has(chId)) continue;
    seen.add(chId);

    const numVal = parseFloat(String(ch.number ?? i + 1));
    const numStr = Number.isFinite(numVal) ? String(numVal) : String(i + 1);
    const extraTitle = String(ch.title || "").trim();
    const publishedAt = String(ch.publishedAt || ch.createdAt || "").trim() || undefined;

    out.push({
      id: chId,
      number: Number.isFinite(numVal) ? numVal : i + 1,
      numberStr: numStr,
      slug: chId,
      chapterSlug: String(ch.slug || ""),
      title: extraTitle && !/^الفصل\s*\d+/i.test(extraTitle)
        ? `الفصل ${numStr} — ${extraTitle}`
        : `الفصل ${numStr}`,
      url: seriesSlug && ch.slug
        ? `${MANGATUK_SITE_BASE}/series/${encodeURIComponent(String(seriesSlug))}/${encodeURIComponent(String(ch.slug))}`
        : `${MANGATUK_SITE_BASE}/chapter/${encodeURIComponent(chId)}`,
      createdAt: publishedAt,
      date: publishedAt ? publishedAt.slice(0, 10) : undefined,
    });
  }
  out.sort((a, b) => a.number - b.number);
  return out;
}

function extractComparableTitleKeys(item) {
  if (!item || typeof item !== "object") return [];
  const rawList = [item.englishTitle, item.arabicTitle, item.displayTitle];
  if (typeof item.title === "string") {
    rawList.push(item.title);
  } else if (item.title && typeof item.title === "object") {
    rawList.push(item.title.english, item.title.romaji, item.title.native);
  }
  const keys = new Set();
  for (const val of rawList) {
    const norm = normalizeMangaMatchTitle(val);
    if (norm.length >= 3) keys.add(norm);
  }
  return Array.from(keys);
}

export function mergeAndDedupeMangaCatalog(groups, maxItems = 60) {
  const cleanGroups = (Array.isArray(groups) ? groups : []).filter((g) => Array.isArray(g) && g.length > 0);
  const interleaved = [];
  const maxLen = cleanGroups.reduce((m, g) => Math.max(m, g.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const g of cleanGroups) {
      if (i < g.length) interleaved.push(g[i]);
    }
  }

  const seenIds = new Set();
  const seenTitles = new Set();
  const deduped = [];

  for (const item of interleaved) {
    if (!item || !item.id) continue;
    if (seenIds.has(item.id)) continue;

    const titleKeys = extractComparableTitleKeys(item);

    if (titleKeys.some((k) => seenTitles.has(k))) continue;

    seenIds.add(item.id);
    for (const k of titleKeys) seenTitles.add(k);
    deduped.push(item);
    if (deduped.length >= maxItems) break;
  }

  return deduped;
}

export function mergeAndDedupeMangaLatest(groups, limit = 40) {
  const preparedGroups = (Array.isArray(groups) ? groups : [])
    .filter((g) => Array.isArray(g) && g.length > 0)
    .map((group) => {
      const hasDates = group.some((it) => it?.updatedAt && Number.isFinite(Date.parse(String(it.updatedAt))));
      if (!hasDates) return [...group];
      return [...group].sort((a, b) => {
        const ta = a?.updatedAt ? Date.parse(String(a.updatedAt)) : 0;
        const tb = b?.updatedAt ? Date.parse(String(b.updatedAt)) : 0;
        return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
      });
    });

  const interleaved = [];
  const maxLen = preparedGroups.reduce((m, g) => Math.max(m, g.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const g of preparedGroups) {
      if (i < g.length) interleaved.push(g[i]);
    }
  }

  const seenIds = new Set();
  const seenTitles = new Set();
  const deduped = [];

  for (const item of interleaved) {
    if (!item || !item.id) continue;
    if (seenIds.has(item.id)) continue;

    const titleKeys = extractComparableTitleKeys(item);

    if (titleKeys.some((k) => seenTitles.has(k))) continue;

    seenIds.add(item.id);
    for (const k of titleKeys) seenTitles.add(k);
    deduped.push(item);
    if (deduped.length >= limit) break;
  }

  return deduped;
}
