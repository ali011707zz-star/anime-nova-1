export const LAROZA_BASES = [
  "https://laroza-tv.cyou",
  "https://laroza1.asia",
  "https://laroza.now",
];

export const LAROZA_MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

export const LAROZA_ANIME_SLUGS = new Set([
  "6-anime-series",
  "anime-movies-7",
  "anime",
  "anime-series",
]);

export const LAROZA_NOVA_FILM_SECTIONS = {
  // Series & Drama
  "arabic-series46": { label: "مسلسلات عربية", group: "series", mediaType: "tv" },
  "turkish-3isk-seriess48": { label: "مسلسلات تركية", group: "series", mediaType: "tv" },
  "english-series10": { label: "مسلسلات أجنبية", group: "series", mediaType: "tv" },
  "11indian-series": { label: "مسلسلات هندية", group: "series", mediaType: "tv" },
  "6-asya": { label: "مسلسلات آسيوية", group: "series", mediaType: "tv" },
  "ramadan-2026": { label: "رمضان 2026", group: "ramadan", mediaType: "tv" },
  "13-ramadan-2025": { label: "رمضان 2025", group: "ramadan", mediaType: "tv" },
  "30-ramadan-2024": { label: "رمضان 2024", group: "ramadan", mediaType: "tv" },
  "10-ramadan-2023": { label: "رمضان 2023", group: "ramadan", mediaType: "tv" },
  "39ramadan-2022": { label: "رمضان 2022", group: "ramadan", mediaType: "tv" },
  "24ramadan-2021": { label: "رمضان 2021", group: "ramadan", mediaType: "tv" },
  "9ramadan-2020": { label: "رمضان 2020", group: "ramadan", mediaType: "tv" },
  "ramadan-2019": { label: "رمضان 2019", group: "ramadan", mediaType: "tv" },
  // Movies
  "arabic-movies35": { label: "أفلام عربية", group: "movies", mediaType: "movie" },
  "all_movies_13": { label: "أفلام أجنبية", group: "movies", mediaType: "movie" },
  "indian-movies9": { label: "أفلام هندية", group: "movies", mediaType: "movie" },
  "6-asian-movies": { label: "أفلام آسيوية", group: "movies", mediaType: "movie" },
  "7-aflammdblgh": { label: "أفلام مدبلجة", group: "movies", mediaType: "movie" },
  "8-aflam3isk": { label: "أفلام تركية", group: "movies", mediaType: "movie" },
  // Entertainment (Programs & Plays)
  "tv-programs12": { label: "برامج تلفزيونية", group: "other", mediaType: "tv" },
  "masrh-5": { label: "مسرحيات", group: "other", mediaType: "movie" },
};

export const LAROZA_ANIMATION_SECTIONS = ["7-aflammdblgh", "anime-movies-7"];

const ARABIC_DIGITS_MAP = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

const EP_ORDINAL_WORDS = {
  "الاولي": 1, "الأولى": 1, "الاول": 1, "الأول": 1,
  "الثانية": 2, "الثانيه": 2,
  "الثالثة": 3, "الثالثه": 3,
  "الرابعة": 4, "الرابعه": 4,
  "الخامسة": 5, "الخامسه": 5,
  "السادسة": 6, "السادسه": 6,
  "السابعة": 7, "السابعه": 7,
  "الثامنة": 8, "الثامنه": 8,
  "التاسعة": 9, "التاسعه": 9,
  "العاشرة": 10, "العاشره": 10,
};

export function toAsciiDigits(str) {
  return String(str || "").replace(/[٠-٩]/g, (ch) => ARABIC_DIGITS_MAP[ch] || ch);
}

export function decodeHtmlEntities(input) {
  return String(input || "")
    .replace(/&amp;/gi, "&")
    .replace(/&#0*38;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

export function normalizeArabicTitle(raw) {
  return toAsciiDigits(decodeHtmlEntities(raw))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isAnimeExcludedSlug(slug) {
  const s = String(slug || "").trim().toLowerCase();
  return LAROZA_ANIME_SLUGS.has(s) || s.includes("anime");
}

export function extractLarozaYear(title) {
  const t = toAsciiDigits(decodeHtmlEntities(title));
  const matches = t.match(/\b(19\d{2}|20[0-3]\d)\b/g);
  if (!matches || matches.length === 0) return null;
  const yr = Number(matches[matches.length - 1]);
  return Number.isFinite(yr) ? yr : null;
}

export function extractEpisodeNumber(title) {
  if (!title) return null;
  const t = toAsciiDigits(decodeHtmlEntities(title));
  const hasEpisodeWord = /(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep\.?)/i.test(t);
  if (hasEpisodeWord && /(?:الاخيره|الأخيرة|الاخير|الأخير|final)/i.test(t)) {
    return 9999;
  }
  const numMatch = t.match(/(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep\.?)\s*([0-9]{1,4})/i);
  if (numMatch) {
    return Number.parseInt(numMatch[1], 10);
  }
  const ordMatch = t.match(/(?:الحلقة|الحلقه|حلقة|حلقه)\s+(ال[\u0600-\u06FF]+)/);
  if (ordMatch) {
    const word = normalizeArabicTitle(ordMatch[1]);
    for (const [k, n] of Object.entries(EP_ORDINAL_WORDS)) {
      if (normalizeArabicTitle(k) === word) return n;
    }
  }
  return null;
}

export function buildLarozaSeriesKey(title) {
  let t = toAsciiDigits(decodeHtmlEntities(title));
  t = t.split(/(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep\.?)\s/i)[0] || t;
  t = t.replace(
    /^\s*(?:مشاهدة|مسلسل|فيلم|انمي|أنمي|كرتون|برنامج|مسرحية|مسرحيه)\s+/gi,
    "",
  );
  t = t.replace(
    /\b(?:كامل|كاملة|اون\s*لاين|أون\s*لاين|مترجم|مترجمة|مدبلج|مدبلجة|hd|web-?dl|bluray|1080p|720p|480p)\b/gi,
    " ",
  );
  return normalizeArabicTitle(t);
}

export function cleanLarozaCardTitle(rawTitle, stripEpisode = false) {
  let t = decodeHtmlEntities(rawTitle).replace(/\s+/g, " ").trim();
  t = t.replace(/^مشاهدة\s+/i, "");
  if (stripEpisode) {
    t = t.split(/\s+(?:الحلقة|الحلقه|حلقة|حلقه|episode|ep\.?)\s/i)[0] || t;
  }
  t = t.replace(/\s+(?:كامل|كاملة|اون لاين|أون لاين|HD|hd)\b/gi, " ");
  t = t.replace(/\s+/g, " ").trim();
  return t || decodeHtmlEntities(rawTitle).trim();
}

export function larozaVidToSyntheticId(vid) {
  const s = String(vid || "").trim();
  let hash = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = (hash >>> 0) % 1_800_000_000;
  return -(positive + 100_000_000);
}

function resolveRelativeUrl(rawUrl, baseUrl) {
  const s = decodeHtmlEntities(rawUrl).trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("//")) return `https:${s}`;
  try {
    return new URL(s, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString();
  } catch {
    return s;
  }
}

export function isSectionSeriesDefault(sectionSlug = "") {
  const s = String(sectionSlug || "").toLowerCase();
  const meta = LAROZA_NOVA_FILM_SECTIONS[s];
  if (meta) return meta.mediaType === "tv";
  return /series|ramadan|asya|program|cartoon/i.test(s);
}

export function parseLarozaCategoryItems(html, baseUrl = LAROZA_BASES[0], sectionSlug = "") {
  if (typeof html !== "string" || !html) return [];
  const out = [];
  const seen = new Set();

  const addItem = (href, vid, rawTitle, duration, posterRaw) => {
    const cleanVid = String(vid || "").trim();
    if (!cleanVid || seen.has(cleanVid)) return;
    seen.add(cleanVid);
    const title = decodeHtmlEntities(rawTitle).replace(/\s+/g, " ").trim();
    const episodeNumber = extractEpisodeNumber(title);
    const year = extractLarozaYear(title);
    const isDubbed = /مدبلج|مدبلجة|دبلجة/.test(title) || sectionSlug === "7-aflammdblgh";
    const isSubbed = /مترجم|مترجمة/.test(title);
    const hasEpisode = episodeNumber !== null || /الحلقة|حلقة|مسلسل|كرتون/.test(title);
    const isMovie = !hasEpisode && !isSectionSeriesDefault(sectionSlug);
    const seriesKey = buildLarozaSeriesKey(title);
    const poster = resolveRelativeUrl(posterRaw, baseUrl) || null;
    const url = resolveRelativeUrl(href, baseUrl);
    out.push({
      vid: cleanVid,
      syntheticId: larozaVidToSyntheticId(cleanVid),
      title,
      displayTitle: cleanLarozaCardTitle(title, false),
      seriesTitle: cleanLarozaCardTitle(title, !isMovie),
      seriesKey,
      section: sectionSlug,
      url,
      poster,
      duration: duration ? decodeHtmlEntities(duration).trim() : null,
      episodeNumber,
      year,
      isDubbed,
      isSubbed,
      isMovie,
    });
  };

  const blockRe = /<li class="col-[^"]*">([\s\S]*?)<\/li>/gi;
  const itemRe = /<a\s+[^>]*?href="([^"]*?video\.php\?vid=([0-9A-Za-z]+))"[^>]*?title="([^"]*)"/i;
  const durRe = /pm-label-duration">([^<]*)</i;
  const thumbRe = /data-original-thumbnail="([^"]+)"/i;
  const imgRe = /<img[^>]+?src="([^"]+)"/i;

  let bm;
  while ((bm = blockRe.exec(html)) !== null) {
    const block = bm[1];
    const im = itemRe.exec(block);
    if (!im) continue;
    const dm = durRe.exec(block);
    const pm = thumbRe.exec(block) || imgRe.exec(block);
    addItem(im[1], im[2], im[3], dm?.[1] || null, pm?.[1] || "");
  }

  if (out.length === 0) {
    const linkGlobalRe = /<a\s+[^>]*?href="([^"]*?video\.php\?vid=([0-9A-Za-z]+))"[^>]*?title="([^"]*)"/gi;
    let lm;
    while ((lm = linkGlobalRe.exec(html)) !== null) {
      addItem(lm[1], lm[2], lm[3], null, "");
    }
  }

  return out;
}

export function groupLarozaEpisodesToShows(items, sectionSlug = "") {
  if (!Array.isArray(items) || items.length === 0) return [];
  const forceSeries = isSectionSeriesDefault(sectionSlug);
  const grouped = new Map();
  const ordered = [];

  for (const it of items) {
    const treatAsSeries = forceSeries || !it.isMovie || it.episodeNumber !== null;
    if (!treatAsSeries || !it.seriesKey) {
      ordered.push({ ...it, episodeCount: 1, groupedVids: [it.vid] });
      continue;
    }
    const existing = grouped.get(it.seriesKey);
    if (!existing) {
      const entry = {
        ...it,
        displayTitle: it.seriesTitle || it.displayTitle,
        episodeCount: 1,
        groupedVids: [it.vid],
      };
      grouped.set(it.seriesKey, entry);
      ordered.push(entry);
    } else {
      existing.episodeCount += 1;
      existing.groupedVids.push(it.vid);
      if (!existing.poster && it.poster) existing.poster = it.poster;
      const curEp = Number(existing.episodeNumber || 0);
      const nextEp = Number(it.episodeNumber || 0);
      if (nextEp > curEp && nextEp < 9999) {
        existing.latestEpisodeNumber = nextEp;
      }
    }
  }
  return ordered;
}

export function parseLarozaMetaRefreshVid(html) {
  if (typeof html !== "string" || !html) return null;
  const m = html.match(/http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"'>]+)["']/i);
  if (!m?.[1]) return null;
  const target = decodeHtmlEntities(m[1]);
  const vidM = target.match(/[?&]vid=([0-9A-Za-z]+)/i);
  return vidM?.[1] || null;
}

export function parseLarozaVideoDetail(html, vid, baseUrl = LAROZA_BASES[0]) {
  if (typeof html !== "string" || !html) return null;
  const refreshVid = parseLarozaMetaRefreshVid(html);
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const rawTitle = decodeHtmlEntities((titleM?.[1] || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  const ogImgM = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  const ogDescM = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  const embedM = html.match(/src=["']([^"']*embed\.php\?vid=[^"']+)["']/i);

  const key = buildLarozaSeriesKey(rawTitle);
  const related = [];
  const seen = new Set();
  const linkRe = /<a\s+[^>]*?href="([^"]*?video\.php\?vid=([0-9A-Za-z]+))"[^>]*?title="([^"]*)"/gi;
  let lm;
  while ((lm = linkRe.exec(html)) !== null) {
    const rvid = lm[2];
    if (!rvid || rvid === vid || seen.has(rvid)) continue;
    seen.add(rvid);
    const rtitle = decodeHtmlEntities(lm[3]).replace(/\s+/g, " ").trim();
    related.push({
      vid: rvid,
      title: rtitle,
      seriesKey: buildLarozaSeriesKey(rtitle),
      url: resolveRelativeUrl(lm[1], baseUrl),
      episodeNumber: extractEpisodeNumber(rtitle),
    });
  }

  return {
    vid,
    redirectVid: refreshVid,
    title: rawTitle,
    cleanTitle: cleanLarozaCardTitle(rawTitle, true),
    seriesKey: key,
    description: ogDescM?.[1] ? decodeHtmlEntities(ogDescM[1]).trim() : "",
    poster: ogImgM?.[1] ? resolveRelativeUrl(ogImgM[1], baseUrl) : null,
    embedUrl: embedM?.[1] ? resolveRelativeUrl(embedM[1], baseUrl) : `${baseUrl}/embed.php?vid=${vid}`,
    url: `${baseUrl}/video.php?vid=${vid}`,
    episodeNumber: extractEpisodeNumber(rawTitle),
    year: extractLarozaYear(rawTitle),
    related,
  };
}

export function classifyLarozaHost(embedUrl) {
  const cleanUrl = decodeHtmlEntities(embedUrl).trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return null;
  let host = "";
  let origin = "";
  try {
    const u = new URL(cleanUrl);
    host = u.hostname.toLowerCase();
    origin = u.origin;
  } catch {
    return null;
  }
  if (host.includes("dsvplay") || host.includes("dood") || host.includes("hgcloud")) {
    return null;
  }
  if (host.includes("okhd")) {
    return { code: "OK", site: "laroza_ok", label: "السيرفر OK", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 1 };
  }
  if (host.includes("film77")) {
    return { code: "FM", site: "laroza_fm", label: "السيرفر FM", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 2 };
  }
  if (host.includes("vidoba")) {
    return { code: "VB", site: "laroza_vb", label: "السيرفر VB", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 3 };
  }
  if (host.includes("mp4plus")) {
    return { code: "MP", site: "laroza_mp", label: "السيرفر MP", host, origin, embedUrl: cleanUrl, mode: "direct_mp4", priority: 4 };
  }
  if (host.includes("anafast")) {
    return { code: "AF", site: "laroza_af", label: "السيرفر AF", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 5 };
  }
  if (host.includes("vidmoly")) {
    return { code: "VM", site: "laroza_vm", label: "السيرفر VM", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 6 };
  }
  if (host.includes("mixdrop")) {
    return { code: "MX", site: "laroza_mx", label: "السيرفر MX", host, origin, embedUrl: cleanUrl, mode: "mixdrop_mp4", priority: 7 };
  }
  if (host.includes("byse") || host.includes("filemoon") || host.includes("mfw09")) {
    return { code: "BY", site: "laroza_by", label: "السيرفر BY", host, origin, embedUrl: cleanUrl, mode: "byse", priority: 8 };
  }
  if (host.includes("voe.") || host.includes("caseyseemavoid")) {
    return { code: "VE", site: "laroza_ve", label: "السيرفر VE", host, origin, embedUrl: cleanUrl, mode: "voe", priority: 9 };
  }
  if (host === "ok.ru" || host.endsWith(".ok.ru")) {
    return { code: "OR", site: "laroza_or", label: "السيرفر OR", host, origin, embedUrl: cleanUrl, mode: "okru", priority: 10 };
  }
  if (host.includes("vidspeed")) {
    return { code: "VS", site: "laroza_vs", label: "السيرفر VS", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 11 };
  }
  if (host.includes("uqload")) {
    return { code: "UQ", site: "laroza_uq", label: "السيرفر UQ", host, origin, embedUrl: cleanUrl, mode: "direct_mp4", priority: 12 };
  }
  if (host.includes("upzur")) {
    return { code: "UZ", site: "laroza_uz", label: "السيرفر UZ", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 13 };
  }
  if (host.includes("streamhls")) {
    return { code: "SH", site: "laroza_sh", label: "السيرفر SH", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 14 };
  }
  if (host.includes("vidara")) {
    return { code: "VR", site: "laroza_vr", label: "السيرفر VR", host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 15 };
  }
  if (host === "vk.com" || host.endsWith(".vk.com") || host.includes("vkvideo")) {
    return { code: "VK", site: "laroza_vk", label: "السيرفر VK", host, origin, embedUrl: cleanUrl, mode: "vk", priority: 16 };
  }
  const slugCode = host.replace(/^www\./, "").slice(0, 2).toUpperCase() || "LZ";
  return { code: slugCode, site: `laroza_${slugCode.toLowerCase()}`, label: `السيرفر ${slugCode}`, host, origin, embedUrl: cleanUrl, mode: "packer_hls", priority: 20 };
}

export function parseLarozaPlayServers(html, baseUrl = LAROZA_BASES[0]) {
  if (typeof html !== "string" || !html) return [];
  const rawUrls = [];
  const seen = new Set();
  const pushUrl = (raw) => {
    const abs = resolveRelativeUrl(raw, baseUrl);
    if (!abs || seen.has(abs)) return;
    seen.add(abs);
    rawUrls.push(abs);
  };
  const attrRe = /data-embed-url\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    pushUrl(m[1]);
  }
  const iframeRe = /<iframe[^>]+src\s*=\s*["']([^"']+)["']/gi;
  while ((m = iframeRe.exec(html)) !== null) {
    const candidate = m[1];
    if (/doubleclick|googlesyndication|googletagmanager/i.test(candidate)) continue;
    pushUrl(candidate);
  }
  return rawUrls
    .map(classifyLarozaHost)
    .filter(Boolean)
    .sort((a, b) => a.priority - b.priority);
}

export function buildPlayerUrlCandidates(url) {
  const clean = decodeHtmlEntities(url).trim();
  if (!clean) return [];
  const candidates = [];
  const seen = new Set();
  const add = (u) => {
    if (u && !seen.has(u)) {
      seen.add(u);
      candidates.push(u);
    }
  };
  try {
    const p = new URL(clean);
    const fixedPath = p.pathname.replace(/\/(?:embed-)+/gi, "/embed-");
    if (fixedPath !== p.pathname) {
      const fixedUrl = new URL(clean);
      fixedUrl.pathname = fixedPath;
      add(fixedUrl.toString());
    }
    add(clean);
    const strippedPath = p.pathname.replace(/\/(?:embed-)+/gi, "/");
    if (strippedPath !== p.pathname) {
      const strippedUrl = new URL(clean);
      strippedUrl.pathname = strippedPath;
      add(strippedUrl.toString());
    }
  } catch {
    add(clean);
  }
  return candidates;
}

export function unpackDeanEdwardsPacker(html) {
  if (typeof html !== "string" || !html.includes("eval(function(p,a,c,k,e,")) return "";
  const out = [];
  const re =
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\(\s*(['"])((?:\\[\s\S]|(?!\1)[\s\S])*)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])((?:\\[\s\S]|(?!\5)[\s\S])*)\5\.split\(['"]\|['"]\)/g;
  let m;
  while ((m = re.exec(html)) !== null && out.length < 8) {
    try {
      const payload = m[2].replace(/\\(['"\\])/g, "$1");
      const radix = Number.parseInt(m[3], 10);
      let count = Number.parseInt(m[4], 10);
      const symtab = m[6].split("|");
      if (!Number.isFinite(radix) || radix < 2 || radix > 62 || !Number.isFinite(count) || count > 25000) continue;
      const encodeBase = (n) => {
        const prefix = n < radix ? "" : encodeBase(Math.floor(n / radix));
        const rem = n % radix;
        return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
      };
      let unpacked = payload;
      while (count--) {
        if (symtab[count]) {
          unpacked = unpacked.replace(new RegExp(`\\b${encodeBase(count)}\\b`, "g"), symtab[count]);
        }
      }
      out.push(unpacked.replace(/\\\//g, "/"));
    } catch {}
  }
  return out.join("\n");
}

export function extractMediaStreamsFromHostHtml(html, playerUrl) {
  if (typeof html !== "string" || !html) return [];
  const unpacked = unpackDeanEdwardsPacker(html);
  const combined = `${html}\n${unpacked}`;
  let origin = "";
  try {
    origin = new URL(playerUrl).origin;
  } catch {}
  const urls = [];
  const seen = new Set();
  const push = (raw, explicitType) => {
    let u = String(raw || "").replace(/\\\//g, "/").trim();
    if (!u) return;
    if (u.startsWith("//")) u = `https:${u}`;
    if (!/^https?:\/\//i.test(u)) return;
    if (/\.(?:jpg|jpeg|png|webp|gif|svg|css|js|vtt|srt|ico|html?)(\?|$)/i.test(u)) return;
    if (/test-videos\.co\.uk|big_buck_bunny|samplelib\.com|jwplayer|googlesyndication/i.test(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    const lower = u.toLowerCase();
    const isHls = explicitType === "hls" || /\.m3u8(\?|$)|\/hls\d*\/|\.urlset\//i.test(lower);
    urls.push({
      url: u,
      type: isHls ? "hls" : "mp4",
      headers: origin ? { Referer: `${origin}/`, Origin: origin, "User-Agent": LAROZA_MOBILE_UA } : { "User-Agent": LAROZA_MOBILE_UA },
    });
  };
  const mdM = combined.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i);
  if (mdM?.[1]) push(mdM[1], "mp4");
  const reMedia = /(?:https?:)?\/\/[^"'<>\s\\]+?\.(?:m3u8|mp4)(?:[^"'<>\s\\]*)?/gi;
  let mm;
  while ((mm = reMedia.exec(combined)) !== null) {
    push(mm[0]);
  }
  return urls;
}

export function matchLarozaSearchCandidate(candidates, target) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const targetIsTv = target?.tmdbType === "tv" || target?.mediaType === "series";
  const wantedEp = targetIsTv ? Number(target?.episode || 1) : null;
  const wantedYear = target?.year ? Number(target.year) : null;
  const targetTitles = [target?.titleAr, target?.titleEn, target?.title]
    .map((s) => buildLarozaSeriesKey(s || ""))
    .filter((s) => s.length >= 2);
  if (targetTitles.length === 0) return null;
  let best = null;
  let bestScore = 0;
  for (const item of candidates) {
    if (!item?.vid) continue;
    if (isAnimeExcludedSlug(item.section)) continue;
    const candKey = item.seriesKey || buildLarozaSeriesKey(item.title || "");
    if (!candKey) continue;
    let score = 0;
    for (const tk of targetTitles) {
      if (candKey === tk) {
        score = Math.max(score, 100);
      } else if (candKey.includes(tk) || tk.includes(candKey)) {
        const ratio = Math.min(candKey.length, tk.length) / Math.max(candKey.length, tk.length);
        if (ratio >= 0.45) score = Math.max(score, Math.round(78 * ratio));
      } else {
        const aWords = new Set(tk.split(" ").filter((w) => w.length >= 2));
        const bWords = candKey.split(" ").filter((w) => w.length >= 2);
        const common = bWords.filter((w) => aWords.has(w)).length;
        if (common > 0) {
          const overlap = common / Math.max(aWords.size, bWords.length);
          if (overlap >= 0.5) score = Math.max(score, Math.round(70 * overlap));
        }
      }
    }
    if (score < 45) continue;
    if (targetIsTv) {
      if (item.episodeNumber === wantedEp) score += 45;
      else if (item.episodeNumber !== null) score -= 12;
      if (item.isMovie) score -= 35;
    } else {
      if (item.isMovie) score += 20;
      else score -= 35;
    }
    if (wantedYear && item.year) {
      if (item.year === wantedYear) score += 15;
      else if (Math.abs(item.year - wantedYear) >= 3) score -= 15;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 60 ? best : null;
}
