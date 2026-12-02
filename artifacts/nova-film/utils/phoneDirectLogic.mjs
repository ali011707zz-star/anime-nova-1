/**
 * Pure parsing, title matching, deduplication & media extraction logic for
 * direct-from-phone NOVA FILM providers: Akwam, Aflaam, Castle, and VidLink.
 * Zero external dependencies — 100% Hermes/React Native & Node.js compatible.
 */

export function unescapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

export function toLatinDigits(s) {
  return String(s || "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

export function normArabic(s) {
  let t = toLatinDigits(s);
  try {
    t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  } catch {}
  return t
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/[\u0623\u0625\u0622\u0671]/g, "\u0627")
    .replace(/\u0649/g, "\u064a")
    .replace(/\u0629/g, "\u0647");
}

export function titleKey(s) {
  return normArabic(unescapeHtml(s))
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

export function encodeNonAsciiUrl(s) {
  return String(s || "").replace(/[^\x21-\x7e]/g, (c) => {
    try {
      return encodeURIComponent(c);
    } catch {
      return "";
    }
  });
}

const URL_RE = /^(https?:)?\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i;

export function pathOfUrl(u) {
  const s = String(u || "").trim();
  const m = URL_RE.exec(s);
  if (m) return (m[3] || "/") + (m[4] || "");
  const p = s.replace(/#.*$/, "");
  return p.charAt(0) === "/" ? p : "/" + p.replace(/^\.?\//, "");
}

export function absUrl(src, pageUrl) {
  const s = String(src || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  const b = URL_RE.exec(pageUrl || "");
  const scheme = (b && b[1]) || "https:";
  if (s.slice(0, 2) === "//") return scheme + s;
  if (!b) return s;
  return `${scheme}//${b[2]}${s.charAt(0) === "/" ? "" : "/"}${s}`;
}

export function safeDecodeUri(s) {
  try {
    return decodeURIComponent(String(s || ""));
  } catch {
    return String(s || "");
  }
}

export function pathKey(p) {
  return safeDecodeUri(p).toLowerCase().replace(/\/+$/, "");
}

export function extractHostname(url) {
  const m = /^https?:\/\/(?:www\.)?([^/?#:]+)/i.exec(String(url || "").trim());
  return m ? m[1].toLowerCase() : "";
}

export function expandSearchQueries(titles) {
  const out = [];
  const seen = new Set();
  const push = (q) => {
    const clean = String(q || "").replace(/\s+/g, " ").trim();
    const k = titleKey(clean);
    if (clean.length >= 2 && k && !seen.has(k)) {
      seen.add(k);
      out.push(clean);
    }
  };
  for (const raw of titles || []) {
    const t = String(raw || "").trim();
    if (!t) continue;
    push(t);
    // Akwam/Aflaam search engines choke on colons/subtitles (e.g. "Venom: The Last Dance" -> "Venom")
    if (/[:\-–—]/.test(t)) {
      const base = t.split(/[:\-–—]/)[0].trim();
      if (base.length >= 3) push(base);
    }
    // Roman numeral sequel fallback (e.g. "Gladiator II" -> "Gladiator")
    const noRoman = t.replace(/\s+(?:II|III|IV|V|VI)$/i, "").trim();
    if (noRoman !== t && noRoman.length >= 3) push(noRoman);
  }
  return out;
}

export function pickVidlinkPlaybackHeaders(url, isHls, apiHeaders) {
  const u = String(url || "").toLowerCase();
  if (!isHls || u.includes("hakunaymatata.com")) {
    // hakunaymatata CDN returns 429 for ANY Referer and 428 for Mozilla/* UA,
    // while okhttp/ExoPlayer UA without Referer returns HTTP 206 video/mp4 cleanly.
    return { "User-Agent": "okhttp/4.9.3" };
  }
  return apiHeaders || {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    Referer: "https://vidlink.pro/",
    Origin: "https://vidlink.pro",
  };
}

// ---------- Tiny Pure-JS HTML Tree Parser (for Akwam) ----------
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);
const HTML_TOKEN =
  /<!--[\s\S]*?-->|<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/([a-zA-Z][^\s>/]*)[^>]*>|<([a-zA-Z][^\s>/]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|<!?[^>]*>|[^<]+|</g;
const HTML_ATTR =
  /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function parseAttrs(s) {
  const out = {};
  HTML_ATTR.lastIndex = 0;
  let m;
  while ((m = HTML_ATTR.exec(s))) {
    const k = m[1].toLowerCase();
    if (!(k in out)) {
      out[k] = unescapeHtml(
        m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "",
      );
    }
  }
  return out;
}

export function parseHtml(html) {
  const root = { tag: "#root", attrs: {}, kids: [], parent: null };
  let cur = root;
  HTML_TOKEN.lastIndex = 0;
  let m;
  while ((m = HTML_TOKEN.exec(String(html || "")))) {
    if (m[1]) continue;
    if (m[2]) {
      const name = m[2].toLowerCase();
      let n = cur;
      while (n !== root && n.tag !== name) n = n.parent;
      if (n !== root) cur = n.parent;
      continue;
    }
    if (m[3]) {
      const tag = m[3].toLowerCase();
      const node = { tag, attrs: parseAttrs(m[4] || ""), kids: [], parent: cur };
      cur.kids.push(node);
      if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(m[4] || "")) cur = node;
      continue;
    }
    const t = m[0];
    if (t.charAt(0) !== "<" || t === "<") cur.kids.push(unescapeHtml(t));
  }
  return root;
}

const isEl = (n) => typeof n !== "string";
const hasClass = (n, c) =>
  (" " + String((n.attrs && n.attrs.class) || "").replace(/\s+/g, " ") + " ").indexOf(" " + c + " ") >= 0;

function allNodes(node, pred, out = []) {
  for (const k of node.kids) {
    if (!isEl(k)) continue;
    if (pred(k)) out.push(k);
    allNodes(k, pred, out);
  }
  return out;
}

const firstNode = (node, pred) => allNodes(node, pred)[0] || null;
const byId = (root, id) => firstNode(root, (n) => n.attrs.id === id);
const textOf = (n) => (isEl(n) ? n.kids.map(textOf).join(" ") : n);
const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
const within = (n, box) => {
  for (let p = n.parent; p; p = p.parent) if (p === box) return true;
  return false;
};

// ---------- Arabic Ordinal / Season / Episode Helpers ----------
const ARABIC_ORDINALS = [
  ["الاول", 1], ["الثاني", 2], ["الثالث", 3], ["الرابع", 4], ["الخامس", 5],
  ["السادس", 6], ["السابع", 7], ["الثامن", 8], ["التاسع", 9], ["العاشر", 10],
  ["الحادي عشر", 11], ["الثاني عشر", 12], ["الثالث عشر", 13], ["الرابع عشر", 14],
  ["الخامس عشر", 15], ["السادس عشر", 16], ["السابع عشر", 17], ["الثامن عشر", 18],
  ["التاسع عشر", 19], ["العشرون", 20],
]
  .map(([w, n]) => [normArabic(w), n])
  .sort((a, b) => b[0].length - a[0].length);

const ORD_RE = ARABIC_ORDINALS.map((x) => x[0]).join("|");
const SEASON_WORD_RE = new RegExp(`(?:الموسم|الجزء|season|part)\\s*[:\\-]?\\s*(\\d{1,3}(?!\\d)|${ORD_RE})`);
const SEASON_PHRASE_RE = new RegExp(`(?:الموسم|الجزء|season|part)\\s*[:\\-]?\\s*(?:\\d{1,3}(?!\\d)|${ORD_RE})`, "g");
const TITLE_NOISE_RE = /(?:^|\s)(?:فيلم|مسلسل|انمي|برنامج|مترجم|مترجمه|مدبلج|مدبلجه|كامل|اون لاين)(?=\s|$)/g;

export function extractSeasonNumber(name) {
  const t = normArabic(unescapeHtml(name)).toLowerCase().replace(/\s+/g, " ");
  const m = SEASON_WORD_RE.exec(t);
  if (m) {
    if (/^\d/.test(m[1])) return +m[1];
    const hit = ARABIC_ORDINALS.find((x) => x[0] === m[1]);
    if (hit) return hit[1];
  }
  for (const [w, n] of ARABIC_ORDINALS) if (t.indexOf(w) >= 0) return n;
  const nums = (t.match(/\d+/g) || []).filter((x) => x.length <= 3);
  return nums.length ? +nums[nums.length - 1] : 999;
}

export function extractEpisodeNumber(name, path = "") {
  const t = normArabic(unescapeHtml(name)).toLowerCase();
  let m = /(?:حلقه|(?:^|[^a-z])(?:episode|ep))\.?\s*[:\-]?\s*(\d{1,4})(?!\d)/.exec(t);
  if (m) return +m[1];
  const nums = t.match(/\d+/g);
  if (nums) return +nums[nums.length - 1];
  const p = normArabic(safeDecodeUri(path)).toLowerCase();
  m = /(?:حلقه|episode)[-_\s]*(\d{1,4})/.exec(p);
  return m ? +m[1] : null;
}

export function cleanMatchTitle(t) {
  let s = normArabic(unescapeHtml(t))
    .toLowerCase()
    .replace(SEASON_PHRASE_RE, " ")
    .replace(TITLE_NOISE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  const noYear = s.replace(/\(?\b(?:19|20)\d{2}\b\)?\s*$/, "").trim();
  return noYear || s;
}

export function scoreTitleMatch(candidateTitle, wantedTitles) {
  const c = cleanMatchTitle(candidateTitle);
  const ck = titleKey(c);
  if (!ck) return 0;
  const ct = c.split(" ").filter(Boolean);
  let best = 0;
  for (const raw of wantedTitles || []) {
    const wc = cleanMatchTitle(raw);
    const wk = titleKey(wc);
    if (!wk) continue;
    if (wk === ck) return 100;
    if (wk.length >= 4 && ck.length >= 4 && (ck.includes(wk) || wk.includes(ck))) {
      best = Math.max(
        best,
        Math.round(50 + (30 * Math.min(ck.length, wk.length)) / Math.max(ck.length, wk.length)),
      );
    }
    const ww = wc.split(" ").filter(Boolean);
    const ratio = ww.filter((x) => ct.includes(x)).length / Math.max(ww.length, ct.length, 1);
    if (ww.length >= 2 && ratio >= 0.75) {
      best = Math.max(best, Math.round(40 + 40 * ratio));
    }
  }
  return best;
}

// ---------- Akwam Parsers ----------
export function parseAkwamCards(html) {
  const root = typeof html === "string" ? parseHtml(html) : html;
  let scopes = allNodes(
    root,
    (n) => n.tag === "div" && hasClass(n, "col-lg-auto") && hasClass(n, "col-md-4") && hasClass(n, "col-6"),
  );
  if (!scopes.length) scopes = allNodes(root, (n) => n.tag === "h3" && hasClass(n, "entry-title"));
  const out = [];
  const seen = new Set();
  for (const el of scopes) {
    const h3 = el.tag === "h3" ? el : firstNode(el, (n) => n.tag === "h3" && hasClass(n, "entry-title"));
    const a = h3 && firstNode(h3, (n) => n.tag === "a");
    if (!a) continue;
    const title = squash(textOf(a));
    const anyA = el.tag === "h3" ? a : firstNode(el, (n) => n.tag === "a" && n.attrs.href);
    const href = a.attrs.href || (anyA && anyA.attrs.href) || "";
    if (!title || !href) continue;
    const type = /\/movie\//.test(href) ? "movie" : /\/(?:series|shows?)\//.test(href) ? "series" : null;
    const path = pathOfUrl(href);
    const pk = pathKey(path);
    if (!type || seen.has(pk)) continue;
    seen.add(pk);
    out.push({ title, path, type });
  }
  return out;
}

export function parseAkwamPageYear(root) {
  const isYear = (n) => n.tag === "a" && /\/year\//.test(n.attrs.href || "");
  let a = null;
  for (const box of allNodes(
    root,
    (n) => n.tag === "div" && hasClass(n, "font-size-16") && hasClass(n, "text-white"),
  )) {
    a = firstNode(box, isYear);
    if (a) break;
  }
  a = a || firstNode(root, isYear);
  const y = a ? parseInt((toLatinDigits(textOf(a)).match(/\d{4}/) || [])[0], 10) : NaN;
  return y >= 1930 && y <= 2100 ? y : null;
}

export function collectAkwamSeasons(root, pagePath) {
  const h =
    firstNode(root, (n) => n.tag === "h1" && hasClass(n, "entry-title")) ||
    firstNode(root, (n) => n.tag === "h1");
  const title = h ? squash(textOf(h)) : "";
  const out = [{ name: title, path: pagePath }];
  const seen = new Set([pathKey(pagePath)]);
  const isBtn = (n) => n.tag === "a" && hasClass(n, "btn") && /\/series\//.test(n.attrs.href || "");
  let btns = [];
  for (const w of allNodes(root, (n) => n.tag === "div" && hasClass(n, "widget-body"))) {
    for (const k of w.kids) if (isEl(k) && isBtn(k)) btns.push(k);
  }
  if (!btns.length) {
    const box = byId(root, "series-episodes");
    btns = allNodes(root, isBtn).filter((n) => !box || !within(n, box));
  }
  for (const a of btns) {
    const path = pathOfUrl(a.attrs.href);
    const pk = pathKey(path);
    if (seen.has(pk)) continue;
    seen.add(pk);
    out.push({ name: squash(textOf(a)), path });
  }
  return out.map((x) => ({ ...x, num: extractSeasonNumber(x.name) }));
}

export function parseAkwamEpisodes(root) {
  const isEpisode = (n) => n.tag === "a" && /\/episode\//.test(n.attrs.href || "");
  const box =
    allNodes(root, (n) => n.attrs && n.attrs.id === "series-episodes").find((b) => firstNode(b, isEpisode)) ||
    null;
  const names = new Map();
  for (const a of allNodes(box || root, isEpisode)) {
    const path = pathOfUrl(a.attrs.href);
    const h2 = firstNode(a, (n) => n.tag === "h2");
    const list = names.get(path) || [];
    list.push(squash(textOf(h2 || a)));
    names.set(path, list);
  }
  const eps = [];
  for (const [path, list] of names) {
    const name = list.find((x) => /\d|حلق/.test(normArabic(x))) || list.find(Boolean) || "";
    const id = parseInt((/\/episode\/(\d+)/.exec(path) || [])[1], 10) || 0;
    eps.push({ path, name, n: extractEpisodeNumber(name, path), id });
  }
  return eps.sort((a, b) => (a.n == null ? 1e9 : a.n) - (b.n == null ? 1e9 : b.n) || a.id - b.id);
}

export function extractAkwamWatchPaths(root) {
  const out = [];
  for (const a of allNodes(root, (n) => n.tag === "a" && hasClass(n, "link-show") && n.attrs.href)) {
    const p = pathOfUrl(a.attrs.href);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function extractAkwamVideoSources(html, pageUrl, forceHttp = true) {
  const found = allNodes(parseHtml(html), (n) => n.tag === "source" && n.attrs.src).map((n) => ({
    url: absUrl(n.attrs.src, pageUrl),
    q: n.attrs.size || n.attrs.label || n.attrs["data-quality"] || n.attrs.res || "",
  }));
  if (!found.length) {
    const flat = String(html || "").replace(/\\\//g, "/");
    for (const m of flat.match(/https?:\/\/[^"'\s<>\\]+?\.(?:mp4|m3u8)(?:\?[^"'\s<>\\]*)?/gi) || []) {
      found.push({
        url: m,
        q: (/(\d{3,4})p?(?=[^\d]|$)/.exec(m.split("/").pop() || "") || [])[1] || "",
      });
    }
  }
  const seenUrl = new Set();
  const byBucket = new Map();
  for (const item of found) {
    if (!item.url || /\/uploads\/v\.mp4/i.test(item.url)) continue;
    let url = encodeNonAsciiUrl(item.url.replace(/ /g, "%20"));
    if (forceHttp) url = url.replace(/^https:\/\//i, "http://");
    if (seenUrl.has(url)) continue;
    seenUrl.add(url);
    const qn = parseInt((String(item.q).match(/\d{3,4}/) || [])[0], 10) || 720;
    const bucket = qn >= 1080 ? "1080p" : qn >= 720 ? "720p" : "480p";
    if (!byBucket.has(bucket)) {
      byBucket.set(bucket, { url, quality: bucket, qn });
    }
  }
  return Array.from(byBucket.values()).sort((a, b) => b.qn - a.qn);
}

export function matchAkwamSeasons(seasons, s) {
  const exact = seasons.filter((x) => x.num === s);
  if (exact.length) return exact;
  const plain = seasons.filter((x) => x.num === 999);
  if (s === 1 && plain.length === 1) return plain;
  if (plain.length === seasons.length && seasons[s - 1]) return [seasons[s - 1]];
  return [];
}

export function pickAkwamEpisode(eps, e, cumBefore = 0) {
  let hit = eps.find((x) => x.n === e);
  if (hit) return hit;
  const nums = eps.filter((x) => x.n != null).map((x) => x.n);
  if (!nums.length) return eps[e - 1] || null;
  if (cumBefore && Math.min(...nums) > e) {
    hit = eps.find((x) => x.n === cumBefore + e);
    if (hit) return hit;
  }
  return null;
}

// ---------- Aflaam Parsers ----------
function stripHtmlTags(html) {
  return unescapeHtml(String(html || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function cleanAflaamLabel(raw) {
  return stripHtmlTags(raw)
    .replace(/\b\d\.\d\b/g, " ")
    .replace(/\b(?:web[- ]?dl|blu[- ]?ray|brrip|webrip|hdcam|hdtv|hdrip|dvdrip|1080p|720p|480p|4k)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanAflaamSlug(href) {
  const path = safeDecodeUri(pathOfUrl(href));
  const stripped = path
    .replace(/^\/(?:movie|series|shows?|episode)\/\d+\//i, "")
    .replace(/-\d+$/, "");
  return stripped.replace(/[-_/]+/g, " ").trim();
}

export function pickAflaamSearchResult(html, pageUrl, wantedTitles, mediaType = "movie") {
  const host = extractHostname(pageUrl);
  const re = /<a\b[^>]*?href=["'](https?:\/\/[^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  let bestUrl = null;
  let bestScore = 0;
  const wantMovie = mediaType === "movie";
  while ((m = re.exec(String(html || ""))) !== null) {
    const href = m[1];
    if (host && !href.toLowerCase().includes(host)) continue;
    if (/\/(?:category|tag|genre|page|search|login|register|contact|wp-content|wp-admin|feed|author|year|section)\b/i.test(href)) {
      continue;
    }
    if (href.replace(/\/+$/, "") === String(pageUrl).replace(/\/+$/, "")) continue;
    const isMovieHref = /\/movie\//i.test(href);
    const isSeriesHref = /\/(?:series|shows?|episode)\//i.test(href);
    if (wantMovie && isSeriesHref) continue;
    if (!wantMovie && isMovieHref) continue;

    const label = cleanAflaamLabel(m[2]);
    const slugText = cleanAflaamSlug(href);
    const score = Math.max(
      scoreTitleMatch(label, wantedTitles),
      scoreTitleMatch(slugText, wantedTitles),
    );
    const typeBonus = (wantMovie && isMovieHref) || (!wantMovie && isSeriesHref) ? 10 : 0;
    const total = score > 0 ? score + typeBonus : 0;
    if (total > bestScore) {
      bestScore = total;
      bestUrl = href;
    }
  }
  return bestScore >= 80 ? bestUrl : null;
}

export function parseAflaamPageYear(html) {
  const text = String(html || "");
  const titleM = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleM) {
    const ym = titleM[1].match(/\b(19\d{2}|20\d{2})\b/);
    if (ym) return parseInt(ym[1], 10);
  }
  const metaM = text.match(/(?:السنة|سنة الانتاج|إنتاج|year)[^0-9]{0,30}(19\d{2}|20\d{2})/i);
  if (metaM) return parseInt(metaM[1], 10);
  return null;
}

export function findAflaamEpisodeUrl(html, baseUrl, season, episode) {
  const wantEp = parseInt(String(episode), 10);
  const wantSeason = parseInt(String(season), 10) || 1;
  if (Number.isNaN(wantEp)) return null;
  const epRe = /(?:الحلقة|حلقة|episode|ep|e)[\s\-_.:/]*0*(\d{1,4})(?!\d)/i;
  const seasonRe = /(?:الموسم|موسم|season)[\s\-_.:/]*0*(\d{1,2})(?!\d)/i;
  const sxeRe = /(?:^|[^a-z])s0*(\d{1,2})[\s._-]*e0*(\d{1,4})(?!\d)/i;
  const host = extractHostname(baseUrl);
  let best = null;
  const re = /<a\b[^>]*?href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const url = absUrl(m[1], baseUrl);
    if (host && !url.includes(host)) continue;
    const path = safeDecodeUri(url).replace(/^https?:\/\/[^/]+/i, "");
    const text = stripHtmlTags(m[2]);
    let ep = null;
    let sn = null;
    const sx = path.match(sxeRe) || text.match(sxeRe);
    if (sx) {
      sn = parseInt(sx[1], 10);
      ep = parseInt(sx[2], 10);
    }
    if (ep === null) {
      const em = text.match(epRe) || path.match(epRe);
      if (em) ep = parseInt(em[1], 10);
    }
    if (ep !== wantEp) continue;
    if (sn === null) {
      const sm = path.match(seasonRe) || text.match(seasonRe);
      sn = sm ? parseInt(sm[1], 10) : 1;
    }
    if (sn === wantSeason) return url;
    if (!best) best = url;
  }
  return best;
}

export function isAflaamJunkMediaUrl(url) {
  const u = String(url || "").toLowerCase();
  if (!u || !/^https?:\/\//i.test(u)) return true;
  if (/\/uploads\/v\.mp4(?:\?|$)/i.test(u)) return true;
  if (/(?:^|[\/_-])(?:promo|trailer|intro|report|sample|ads?)\//i.test(u) && /aflaam\.com/i.test(u)) return true;
  if (/\.(?:jpg|jpeg|png|webp|gif|svg)(?:\?|$)/i.test(u)) return true;
  return false;
}

export function extractAflaamMediaFromHtml(htmlRaw, pageUrl, baseUrl) {
  const html = String(htmlRaw || "").replace(/\\\//g, "/");
  const rawList = [];

  const srcRegex = /<(?:source|video)[^>]*src=["']([^"']+)["'][^>]*>/gi;
  let sm;
  while ((sm = srcRegex.exec(html)) !== null) {
    const src = absUrl(sm[1], baseUrl);
    if (!isAflaamJunkMediaUrl(src) && (src.includes(".mp4") || src.includes(".m3u8"))) {
      const qM = sm[0].match(/size=["']?(\d+)["']?/i) || src.match(/(\d{3,4})p/i);
      rawList.push({
        url: src,
        qn: qM ? parseInt(qM[1], 10) : 720,
        referer: pageUrl,
      });
    }
  }

  const directMatches = html.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)[^\s"'<>\\]*/gi) || [];
  for (const u of directMatches) {
    if (isAflaamJunkMediaUrl(u)) continue;
    const qM = u.match(/(\d{3,4})p/i);
    rawList.push({
      url: u,
      qn: qM ? parseInt(qM[1], 10) : u.includes("1080") ? 1080 : 720,
      referer: pageUrl,
    });
  }

  const seenUrl = new Set();
  const byBucket = new Map();
  for (const item of rawList) {
    if (seenUrl.has(item.url)) continue;
    seenUrl.add(item.url);
    const bucket = item.qn >= 1080 ? "1080p" : item.qn >= 720 ? "720p" : "480p";
    if (!byBucket.has(bucket)) {
      byBucket.set(bucket, {
        url: item.url,
        quality: bucket,
        qn: item.qn,
        isHls: item.url.toLowerCase().includes(".m3u8"),
        referer: item.referer,
      });
    }
  }
  return Array.from(byBucket.values()).sort((a, b) => b.qn - a.qn);
}

// ---------- Castle Helpers ----------
export function extractCastleCipher(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) throw new Error("Empty Castle response");
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed.data === "string") return parsed.data.trim();
  } catch {}
  return trimmed;
}

export function extractCastleDataBlock(obj) {
  if (obj && obj.data && typeof obj.data === "object") return obj.data;
  return obj || {};
}

export function pickCastleMovieId(searchJson, title, year) {
  const data = extractCastleDataBlock(searchJson);
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) return null;
  const target = cleanMatchTitle(title);
  const targetKey = titleKey(target);
  let best = null;
  let bestScore = -1;
  for (const item of rows) {
    const id = item.id || item.redirectId || item.redirectIdStr;
    if (!id) continue;
    const itemTitle = String(item.title || item.name || "");
    const score = scoreTitleMatch(itemTitle, [title]);
    const itemYear = parseInt(String(item.year || item.publishTime || "").slice(0, 4), 10) || null;
    const yearBonus = year && itemYear && Math.abs(itemYear - Number(year)) <= 1 ? 15 : 0;
    const exactBonus = titleKey(cleanMatchTitle(itemTitle)) === targetKey ? 20 : 0;
    const total = score + yearBonus + exactBonus;
    if (total > bestScore) {
      bestScore = total;
      best = String(id);
    }
  }
  return bestScore >= 50 ? best : null;
}

export function parseCastleVideoStreams(videoJson) {
  const data = extractCastleDataBlock(videoJson);
  const fallbackUrl = typeof data.videoUrl === "string" ? data.videoUrl.trim() : "";
  const rawVideos = Array.isArray(data.videos) && data.videos.length > 0
    ? data.videos
    : fallbackUrl
      ? [{ url: fallbackUrl, resolutionDescription: "720p" }]
      : [];

  const subs = [];
  if (Array.isArray(data.subtitles)) {
    for (const s of data.subtitles) {
      if (s && typeof s.url === "string" && s.url.startsWith("http")) {
        subs.push({
          url: s.url,
          lang: String(s.abbreviate || s.title || "en").toLowerCase(),
          label: String(s.title || s.abbreviate || "Subtitle"),
        });
      }
    }
  }
  const arSub = subs.find((s) => /\b(ar|ara)\b|arab|عرب/i.test(`${s.lang} ${s.label}`));

  // Deduplicate identical URLs (Castle often maps 1080/720/480 to the exact same playlist URL)
  const byUrl = new Map();
  for (const v of rawVideos) {
    const url = String(v?.url || fallbackUrl || "").trim();
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const rawQ = String(v?.resolutionDescription || v?.resolution || "").toLowerCase();
    // Prefer real resolution encoded in URL path (/1080/ vs /720/ vs /480/) if present
    const urlRes = url.match(/\/(2160|1080|720|480)\//);
    const qn = urlRes
      ? parseInt(urlRes[1], 10)
      : /2160|4k/.test(rawQ)
        ? 2160
        : /1080|fhd/.test(rawQ)
          ? 1080
          : /480|sd/.test(rawQ)
            ? 480
            : 720;
    const quality = qn >= 1080 ? "1080p" : qn >= 720 ? "720p" : "480p";
    const existing = byUrl.get(url);
    if (!existing || qn > existing.qn) {
      byUrl.set(url, {
        url,
        quality,
        qn,
        isHls: url.toLowerCase().includes(".m3u8") || url.toLowerCase().includes("/hls"),
        arSubtitleUrl: arSub?.url || undefined,
      });
    }
  }
  return Array.from(byUrl.values()).sort((a, b) => b.qn - a.qn);
}

// ---------- VidLink Helpers ----------
export function parseVidlinkQuality(raw) {
  const s = String(raw || "").toLowerCase();
  if (s.includes("2160") || s.includes("4k")) return { quality: "4K", qn: 2160 };
  if (s.includes("1440") || s.includes("2k")) return { quality: "1440p", qn: 1440 };
  if (s.includes("1080") || s.includes("fhd")) return { quality: "1080p", qn: 1080 };
  if (s.includes("720") || s.includes("hd")) return { quality: "720p", qn: 720 };
  if (s.includes("480") || s.includes("sd")) return { quality: "480p", qn: 480 };
  if (s.includes("360")) return { quality: "360p", qn: 360 };
  return { quality: "720p", qn: 720 };
}

export function pickArabicSubtitleUrl(rawSubtitles) {
  if (!Array.isArray(rawSubtitles)) return undefined;
  for (const sub of rawSubtitles) {
    const url = typeof sub?.url === "string" ? sub.url.trim() : "";
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const meta = normArabic(`${sub.language || ""} ${sub.lang || ""} ${sub.label || ""} ${sub.name || ""}`).toLowerCase();
    if (/(?:^|\b)(?:ar|ara|arabic)(?:\b|$)|عرب/.test(meta)) {
      return url;
    }
  }
  return undefined;
}

export function processVidlinkPayload(data) {
  if (!data || typeof data !== "object") return { streams: [], playlists: [], arSubtitleUrl: undefined };
  const rawSubs =
    data.subtitles ||
    (data.stream && data.stream.subtitles) ||
    data.captions ||
    (data.stream && data.stream.captions) ||
    [];
  const arSubtitleUrl = pickArabicSubtitleUrl(rawSubs);

  const byBucket = new Map();
  const playlists = [];
  const addDirect = (url, rawQ) => {
    const clean = String(url || "").trim();
    if (!clean || !/^https?:\/\//i.test(clean)) return;
    if (/\.(?:srt|vtt)(?:\?|$)/i.test(clean)) return;
    const { quality, qn } = parseVidlinkQuality(rawQ);
    const bucket = qn >= 1080 ? "1080p" : qn >= 720 ? "720p" : "480p";
    const existing = byBucket.get(bucket);
    // Keep highest resolution inside each bucket (e.g. 4K or 1080p in 1080p bucket, prefer 1080p over 4K for mobile stability)
    if (!existing || (qn === 1080 && existing.qn !== 1080) || (existing.qn < 1080 && qn > existing.qn)) {
      byBucket.set(bucket, {
        url: clean,
        quality,
        qn,
        isHls: clean.toLowerCase().includes(".m3u8"),
        arSubtitleUrl,
      });
    }
  };

  if (data.stream && data.stream.qualities && typeof data.stream.qualities === "object") {
    for (const [qKey, qData] of Object.entries(data.stream.qualities)) {
      if (qData && typeof qData.url === "string") addDirect(qData.url, qKey);
    }
    if (typeof data.stream.playlist === "string" && data.stream.playlist.startsWith("http")) {
      playlists.push(data.stream.playlist);
    }
  } else if (data.stream && typeof data.stream.playlist === "string" && data.stream.playlist.startsWith("http")) {
    playlists.push(data.stream.playlist);
  } else if (typeof data.url === "string") {
    addDirect(data.url, data.quality || data.resolution || "1080p");
  } else if (Array.isArray(data.streams)) {
    for (const s of data.streams) {
      if (s && typeof s.url === "string") addDirect(s.url, s.quality || s.resolution || s.label || "720p");
    }
  }

  return {
    streams: Array.from(byBucket.values()).sort((a, b) => b.qn - a.qn),
    playlists,
    arSubtitleUrl,
  };
}

export function parseVidlinkM3U8(content, baseUrl, arSubtitleUrl) {
  const lines = String(content || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const byBucket = new Map();
  let curRes = null;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const rm = line.match(/RESOLUTION=(\d+x\d+)/i);
      curRes = rm ? rm[1] : "";
    } else if (curRes !== null && !line.startsWith("#")) {
      const url = absUrl(line, baseUrl);
      const height = curRes ? parseInt(curRes.split("x")[1] || "720", 10) : 720;
      const qn = Number.isFinite(height) && height > 0 ? height : 720;
      const bucket = qn >= 1080 ? "1080p" : qn >= 720 ? "720p" : "480p";
      if (!byBucket.has(bucket)) {
        byBucket.set(bucket, {
          url,
          quality: qn >= 2160 ? "4K" : bucket,
          qn,
          isHls: true,
          arSubtitleUrl,
        });
      }
      curRes = null;
    }
  }
  return Array.from(byBucket.values()).sort((a, b) => b.qn - a.qn);
}
