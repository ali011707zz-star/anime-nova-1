// dramaExtraLogic.mjs — strict matching helpers for the Eseek (قصة عشق), AlooyTv
// and Asia2TV drama providers in Nova Film. Independent implementation
// written for Nova Film's descriptor pattern: the server only searches and
// matches metadata, extraction/playback/download happen on the user phone.

const GENERIC_WORDS = new Set([
  "مسلسل", "فيلم", "مدبلج", "مدبلجة", "مترجم", "مترجمة", "الموسم", "موسم",
  "الجزء", "جزء", "الحلقة", "حلقة", "كامل", "كاملة", "جميع", "الحلقات",
  "اون", "لاين", "مشاهدة", "تحميل", "بجودة", "عالية", "hd", "series",
  "season", "episode", "the", "a", "an",
  "اول", "الاول", "اولى", "ثاني", "ثانية", "ثالث", "ثالثة", "رابع", "رابعة",
  "خامس", "خامسة", "سادس", "سادسة", "سابع", "سابعة", "ثامن", "ثامنة",
  "تاسع", "تاسعة", "عاشر", "عاشرة",
]);

const ORDINALS = [
  [/الاول|الأول|اولى|الأولى/, 1], [/الثاني|الثانى|ثانية/, 2],
  [/الثالث|ثالثة/, 3], [/الرابع|رابعة/, 4], [/الخامس|خامسة/, 5],
  [/السادس|سادسة/, 6], [/السابع|سابعة/, 7], [/الثامن|ثامنة/, 8],
  [/التاسع|تاسعة/, 9], [/العاشر|عاشرة/, 10],
];

export function normalizeDramaWords(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/[إأآا]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[^a-z0-9؀-ۿ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.startsWith("ال") && w.length > 4 ? w.slice(2) : w));
}

function meaningfulWords(raw) {
  return normalizeDramaWords(raw).filter(
    (w) => w.length >= 2 && !GENERIC_WORDS.has(w) && !/^\d+$/.test(w),
  );
}

/**
 * Strict title match: every meaningful query word must appear in the
 * candidate, and the candidate may carry at most one extra meaningful
 * word (guards against spin-offs / different works sharing a word).
 */
export function dramaTitleMatches(candidateTitle, queries) {
  // Drop site-name suffixes like "مسلسل الطائر الرفراف - قصة عشق".
  const head = String(candidateTitle || "").split(/\s[-|]\s/)[0];
  const cand = meaningfulWords(head);
  if (cand.length === 0) return false;
  const candSet = new Set(cand);
  for (const q of queries || []) {
    const qw = meaningfulWords(q);
    if (qw.length === 0) continue;
    if (!qw.every((w) => candSet.has(w))) continue;
    const extra = cand.filter((w) => !qw.includes(w));
    if (extra.length === 0) return true;
  }
  return false;
}

export function parseSeasonMarker(text) {
  const t = String(text || "");
  const num = t.match(/(?:الموسم|موسم|season|s)\s*[:\-]?\s*(\d{1,2})\b/i);
  if (num) return Number.parseInt(num[1], 10);
  const norm = normalizeDramaWords(t).join(" ");
  for (const [re, n] of ORDINALS) {
    if (re.test(t) || re.test(norm)) return n;
  }
  return null;
}

export function parseEpisodeMarker(text) {
  const t = String(text || "");
  const m =
    t.match(/(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep)\s*[:#\-]?\s*(\d{1,4})(?!\d)/i) ||
    t.match(/ep#\s*(\d{1,4})(?!\d)/i);
  return m ? Number.parseInt(m[1], 10) : null;
}

function stripTags(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function absUrl(href, base) {
  try {
    return new URL(String(href || "").replace(/&amp;/g, "&"), base).toString();
  } catch {
    return "";
  }
}

/** Search-result anchors: href + title attr / anchor text. */
export function parseSearchAnchors(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const attrs = m[1];
    const href = attrs.match(/href=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const url = absUrl(href, base);
    if (!url || seen.has(url)) continue;
    if (/\/(?:category|tag|genre|page|search|login|register|wp-content|wp-admin|feed|author)\b/i.test(url)) continue;
    const titleAttr = attrs.match(/title=["']([^"']+)["']/i)?.[1] || "";
    const text = stripTags(m[2]);
    const title = titleAttr || text;
    if (!title || title.length < 3) continue;
    seen.add(url);
    out.push({ url, title });
  }
  return out;
}

/**
 * Find the exact episode link on a series page. Episode number must match
 * exactly (ep 1 never matches ep 101); an explicit season marker, when
 * present, must match the requested season.
 */
function extractEpFromUrl(url) {
  let decoded = String(url || "");
  try { decoded = decodeURIComponent(decoded); } catch {}
  const m =
    decoded.match(/(?:الحلقة|الحلقه|حلقة|حلقه)[-_/\s]+(\d{1,4})(?!\d)/i)?.[1] ||
    decoded.match(/-ep[-_/]?(\d{1,4})(?!\d)/i)?.[1] ||
    // Akwam: /show/episode/<page-id>/<slug>/الحلقة-<n> — the number right
    // after episode/ is a page id, not the episode number (handled above).
    (!/\/show\/episode\/\d+\//i.test(decoded)
      ? decoded.match(/episode[-_/](\d{1,4})(?!\d)/i)?.[1]
      : undefined);
  return m ? Number.parseInt(m, 10) : null;
}

export function findExactEpisodeLink(html, base, season, ep) {
  const anchors = parseSearchAnchors(html, base);
  for (const a of anchors) {
    const urlEp = extractEpFromUrl(a.url);
    const textEp = parseEpisodeMarker(a.title);
    const foundEp = urlEp !== null ? urlEp : textEp;
    if (foundEp !== ep) continue;
    let decodedUrl = a.url;
    try { decodedUrl = decodeURIComponent(a.url); } catch {}
    const markerSeason = parseSeasonMarker(a.title) ?? parseSeasonMarker(decodedUrl);
    if (markerSeason !== null && markerSeason !== season) continue;
    return a.url;
  }
  // Fallback for self-closing <a href="..."/> tags where title text sits outside <a>
  const hrefRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = hrefRe.exec(String(html || ""))) !== null) {
    const url = absUrl(m[1], base);
    if (!url || /\/(?:category|tag|genre|page|search|wp-content|wp-admin)\b/i.test(url)) continue;
    if (extractEpFromUrl(url) !== ep) continue;
    let decodedUrl = url;
    try { decodedUrl = decodeURIComponent(url); } catch {}
    const markerSeason = parseSeasonMarker(decodedUrl);
    if (markerSeason !== null && markerSeason !== season) continue;
    return url;
  }
  return "";
}

const ESEEK_EMBED_TEMPLATES = {
  "arab hd": "https://arabhd.onl/embed-{id}.html",
  estream: "https://arabveturk.com/embed-{id}.html",
  box: "https://youdboox.com/embed-{id}.html",
  now: "https://extreamnow.org/embed-{id}.html",
  "red hd": "https://iplayerhls.com/e/{id}",
  "pro hd": "https://w.larhu.website/play.php?id={id}",
};

/**
 * Eseek episode pages carry a ?post=<base64 JSON> watch link listing
 * server names+ids; map known names to their embed page templates.
 * Unknown servers (e.g. dailymotion) are skipped: only hosts the phone
 * extractor can turn into a direct stream in our own player are emitted.
 */
export function extractEseekEmbedUrls(html) {
  const out = [];
  const seen = new Set();
  const re = /[?&]post=([A-Za-z0-9+/=%]+)/g;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    try {
      const json = JSON.parse(
        Buffer.from(decodeURIComponent(m[1]), "base64").toString("utf8"),
      );
      for (const srv of json?.servers || []) {
        const tpl = ESEEK_EMBED_TEMPLATES[String(srv?.name || "").toLowerCase().trim()];
        if (!tpl || !srv?.id) continue;
        const url = tpl.replace("{id}", encodeURIComponent(String(srv.id)));
        if (!seen.has(url)) {
          seen.add(url);
          out.push(url);
        }
      }
    } catch { /* skip malformed payload */ }
  }
  // Plain iframe embeds as a secondary path.
  const iframeRe = /<iframe[^>]*src=["']([^"']+)["']/gi;
  while ((m = iframeRe.exec(String(html || ""))) !== null) {
    const url = m[1].replace(/&amp;/g, "&");
    if (/^https?:\/\//i.test(url) && !seen.has(url) &&
        !/(?:youtube|facebook|google|doubleclick)/i.test(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

/**
 * Rank AlooyTv candidates by exact title & requested season so "العتاولة 2"
 * never hijacks season 1 when "العتاولة" is also present.
 */
export function rankAlooyCandidates(candidates, queries, season) {
  const scored = [];
  for (const c of candidates || []) {
    if (!dramaTitleMatches(c.title, queries)) continue;
    const explicitSeason =
      parseSeasonMarker(c.title) ??
      (() => {
        const m = String(c.title || "").trim().match(/\s(\d{1,2})$/);
        return m ? Number.parseInt(m[1], 10) : null;
      })();
    if (explicitSeason !== null && explicitSeason !== season) continue;
    const score = explicitSeason === season ? 2 : 1;
    scored.push({ ...c, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/** AlooyTv search results: .movie-title blocks with title + watch link. */
export function parseAlooySearchResults(html, base) {
  const out = [];
  const re = /movie-title[^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const url = absUrl(m[1], base);
    const title = stripTags(m[2]);
    if (url && title) out.push({ url, title });
  }
  return out;
}

/**
 * AlooyTv episode links grouped by season blocks. Returns only the exact
 * requested season+episode link; never falls back to another season or
 * to the first episode.
 */
export function findAlooyEpisodeLink(html, base, season, ep) {
  const parts = String(html || "").split(/(?=<div\s+class=["']season["'])/i);
  const blocks = parts.length > 1 ? parts : [String(html || "")];
  for (const block of blocks) {
    if (blocks.length > 1 && !/^<div\s+class=["']season["']/i.test(block)) continue;
    const heading = block.match(/movie-heading[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    const blockSeason = blocks.length > 1 ? parseSeasonMarker(stripTags(heading)) ?? 1 : season;
    if (blockSeason !== season) continue;
    const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(block)) !== null) {
      const attrs = m[1];
      if (!/btn-ep/i.test(attrs)) continue;
      const href = attrs.match(/href=["']([^"']+\?key=[^"']+)["']/i)?.[1];
      if (!href) continue;
      const text = stripTags(m[2]);
      const num = text.match(/(\d{1,4})(?!\d)/);
      if (num && Number.parseInt(num[1], 10) === ep) return absUrl(href, base);
    }
  }
  return "";
}

export function extractSourceTagUrls(html, base) {
  const out = [];
  const re = /<source[^>]*src=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const url = absUrl(m[1].trim(), base);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

/**
 * Reject fake media: images (jpg/png/…), audio, tiny files. MP4 must be
 * a real video content type (or octet-stream) and, when size is known,
 * at least 5MB. HLS playlists are exempt from the size floor.
 */
export function isValidDramaMediaCandidate(url, contentType, sizeBytes) {
  const u = String(url || "");
  if (!/^https?:\/\//i.test(u)) return false;
  if (/\.(?:jpe?g|png|gif|webp|svg|ico|bmp)(?:[?#]|$)/i.test(u)) return false;
  if (/\.(?:mp3|m4a|aac|ogg|wav|flac)(?:[?#]|$)/i.test(u)) return false;
  const ct = String(contentType || "").toLowerCase();
  if (ct.startsWith("image/") || ct.startsWith("audio/")) return false;
  const isHls = /\.m3u8(?:[?#]|$)/i.test(u) || ct.includes("mpegurl");
  if (isHls) return true;
  const isMp4 = /\.mp4(?:[?#]|$)/i.test(u) || ct.includes("video/mp4");
  if (!isMp4) return false;
  if (ct && !ct.includes("video/") && !ct.includes("octet-stream")) return false;
  if (typeof sizeBytes === "number" && sizeBytes > 0 && sizeBytes < 5 * 1024 * 1024) return false;
  return true;
}

/**
 * Exact contiguous title phrase inside a longer page title, e.g.
 * "صفقتي مع الشيطان My Demon حلقات كاملة" contains "My Demon".
 * Word-boundary exact sequence only: a spin-off sharing words in a
 * different order or with extra words between them does not match.
 */
export function containsExactTitlePhrase(pageTitle, queries) {
  const hay = " " + normalizeDramaWords(pageTitle).join(" ") + " ";
  for (const q of queries || []) {
    const qw = normalizeDramaWords(q).filter((w) => w.length >= 2);
    if (qw.length === 0) continue;
    if (hay.includes(" " + qw.join(" ") + " ")) return true;
  }
  return false;
}

/**
 * Asia2TV search results are poster links with empty anchor text; the
 * work title lives in the URL slug. Return unique work-page candidates
 * (decoded slug as title), excluding category/status/news sections.
 */
export function parseAsia2TvCandidates(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const url = absUrl(m[1], base);
    if (!url || seen.has(url)) continue;
    let slug = "";
    try {
      const u = new URL(url);
      if (!/asia2tv/i.test(u.hostname)) continue;
      slug = decodeURIComponent(u.pathname).replace(/^\/+|\/+$/g, "");
    } catch { continue; }
    if (!slug || slug.includes("/")) continue;
    if (/^(?:category|status|completed-dramas|upcoming-drama|feed|wp-|star|contact|privacy|disclaimer|about|dmca|terms)/i.test(slug)) continue;
    seen.add(url);
    out.push({ url, title: slug.replace(/-/g, " ") });
  }
  return out;
}

/**
 * Asia2TV episode pages list servers as <li data-server="embed-url">.
 * Return embed URLs in page order, deduplicated.
 */
export function extractDataServerEmbeds(html) {
  const out = [];
  const seen = new Set();
  const re = /data-server=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const url = m[1].replace(/&amp;/g, "&").trim();
    if (/^https?:\/\//i.test(url) && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

/**
 * Akwam series titles carry an explicit season ("My Demon الموسم الاول",
 * "Çukur الجزء الاول") and sometimes a dubbed marker. Match only when
 * the season is explicit and equals the requested one, the work is not
 * a dubbed variant, and the remaining title matches exactly.
 */
export function akwamCandidateSeason(title) {
  const marker = parseSeasonMarker(title);
  if (marker !== null) return marker;
  const trailing = String(title || "").trim().match(/\s(\d{1,2})$/);
  return trailing ? Number.parseInt(trailing[1], 10) : null;
}

export function akwamTitleMatches(candidateTitle, queries, season) {
  const t = String(candidateTitle || "");
  if (/مدبلج/.test(t)) return false;
  const candSeason = akwamCandidateSeason(t);
  const hasArabic = /[\u0600-\u06FF]/.test(t) || (queries || []).some((q) => /[\u0600-\u06FF]/.test(String(q || "")));
  if (candSeason !== season && !(season === 1 && candSeason === null && hasArabic)) return false;
  const stripped = t
    .replace(/(?:الموسم|الجزء)\s+\S+/g, " ")
    .replace(/\s\d{1,2}\s*$/, " ")
    .replace(/مدبلج[ة]?/g, " ");
  return dramaTitleMatches(stripped, queries) || containsExactTitlePhrase(stripped, queries);
}

/** Akwam search-result series links: /series/<id>/<slug> or /shows/<id>/<slug>. */
export function parseAkwamSearchResults(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href=["']([^"']*\/(?:series|shows)\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const url = absUrl(m[1], base);
    // Search cards are poster links; the work title lives in the slug.
    let title = stripTags(m[2]);
    try {
      const slug = decodeURIComponent(new URL(url).pathname)
        .replace(/^\/(?:series|shows)\/\d+\//, "").replace(/\/+$/, "");
      if (slug) title = slug.replace(/-/g, " ");
    } catch { /* keep anchor text */ }
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title });
  }
  return out;
}

/** Akwam episode pages link watch pages per quality: /watch/<id>/... ordered highest quality first. */
export function extractAkwamWatchItems(html, base) {
  const items = [];
  const seen = new Set();
  const body = String(html || "");
  const re = /href=["']([^"']*\/watch\/\d+\/[^"']+)["']/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const url = absUrl(m[1], base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const ctx = body.slice(Math.max(0, m.index - 220), m.index + 40);
    const dqMatches = [...ctx.matchAll(/data-quality=["'](\d+)["']/gi)];
    const dq = dqMatches.length ? (Number.parseInt(dqMatches[dqMatches.length - 1][1], 10) || 0) : 0;
    const tier = dq >= 5 ? "1080p FHD" : dq === 3 ? "480p SD" : "720p HD";
    items.push({ url, qualityScore: dq, tier });
  }
  items.sort((a, b) => b.qualityScore - a.qualityScore);
  return items;
}

export function extractAkwamWatchUrls(html, base) {
  return extractAkwamWatchItems(html, base).map((i) => i.url);
}

/**
 * Asia2TV lists old embed mirrors, many globally dead: OK.ru videos
 * blocked for copyright or whose author was blocked (embed page has no
 * data-options metadata), DoodStream "Video not found", YourUpload
 * "Content Invalid", and plain 404/410 embeds. Those fail on every
 * phone, so they are not emitted. Anything inconclusive from the
 * server (timeout, 403, bot wall) is kept: phone extraction decides.
 */
export function isProvenDeadEmbed(status, html, host) {
  if (status === 404 || status === 410) return true;
  const body = String(html || "");
  if (!body) return false;
  const h = String(host || "").toLowerCase();
  if (h.includes("ok.ru") && !/data-options=/i.test(body)) return true;
  const head = body.slice(0, 5000);
  if (/video not found|content invalid|file is no longer available|expired or has been deleted|file was deleted|file not found|this video has been deleted/i.test(head)) {
    return true;
  }
  return false;
}

/**
 * Filter unsupported social/dead hosts and prioritize the most reliable
 * phone-extractable hosts before slicing so servers like uqload/filelions
 * are never pushed off the list by vk/dailymotion/broken entries.
 */
export function prioritizeAsia2TvEmbeds(urls) {
  const rank = (host) => {
    if (host.includes("ok.ru")) return 1;
    if (/uqload|filelions|flaswish|streamwish|vidhide|earnvid|vidfast/i.test(host)) return 2;
    if (/vidmoly|streamvid|upstream|youdboox|mdy48tn97|vid1shar|vadbam/i.test(host)) return 3;
    return 4;
  };
  return [...(urls || [])]
    .filter((u) => {
      try {
        const host = new URL(u).hostname.toLowerCase();
        return !/(?:youtube|facebook|google|doubleclick|vk\.com|vkvideo|dailymotion|tiktok|twitter|instagram)/i.test(host);
      } catch {
        return false;
      }
    })
    .sort((a, b) => rank(new URL(a).hostname.toLowerCase()) - rank(new URL(b).hostname.toLowerCase()));
}

function isSafePublicHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Strip third-party workers.dev / m3u8-proxy / mp4-proxy wrappers so the
 * mobile player hits the underlying CDN directly instead of a third-party proxy.
 */
export function unwrapThirdPartyProxyUrl(rawUrl) {
  let current = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(current)) return current;
  const patterns = [
    /^https:\/\/[^/]+\.workers\.dev\/(?:m3u8|mp4)-proxy\?url=(.+?)(?:&|$)/i,
    /^https:\/\/[^/]+\.workers\.dev\/((?:https?:\/\/|https?%3A%2F%2F).+)$/i,
    /\/(?:m3u8|mp4)-proxy\?url=(.+?)(?:&|$)/i,
    /\/api\/[^/]+\/proxy\?url=(.+?)(?:&|$)/i,
    /\/proxy\?(?:[^#]*&)?url=([^&#]+)/i,
    /\/stream\/proxy\/(https?(?::\/\/|%3A%2F%2F).+)$/i,
  ];
  for (let depth = 0; depth < 3; depth++) {
    let matched = "";
    for (const pat of patterns) {
      const m = current.match(pat);
      if (m?.[1]) {
        matched = m[1];
        break;
      }
    }
    if (!matched) break;
    let decoded = matched;
    for (let i = 0; i < 2; i++) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      } catch { break; }
    }
    if (isSafePublicHttpUrl(decoded)) {
      current = decoded;
    } else {
      break;
    }
  }
  return current;
}
