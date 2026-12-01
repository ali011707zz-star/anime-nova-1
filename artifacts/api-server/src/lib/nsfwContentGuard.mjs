/**
 * Strict family-safe content & image guard for Anime NOVA news & media lookups.
 * Prevents NSFW, hentai, ecchi, erotic, and unrelated adult thumbnails from ever
 * entering the news feed or image proxy.
 */

const BLOCKED_GENRES = new Set(["hentai", "ecchi", "erotica"]);

const BLOCKED_TAG_KEYWORDS = [
  "nudity",
  "sexual content",
  "bondage",
  "rape",
  "netorare",
  "ntr",
  "ero guro",
  "ahegao",
  "exhibitionism",
  "fetish",
  "incest",
  "bdsm",
  "large breasts",
  "naked",
  "pantsu",
  "pantyshot",
  "prostitution",
  "voyeur",
  "defloration",
  "masturbation",
  "fellatio",
  "lactation",
  "tentacles",
  "boobjob",
  "paizuri",
  "squirting",
  "nakadashi",
  "scat",
  "vore",
  "guro",
  "milf",
  "hentai",
  "ecchi",
  "erotica",
  "nsfw",
  "porn",
  "brothel",
  "stripper",
  "sex",
  "erotic",
  "uncensored",
  "lingerie",
];

// Explicit blocked image fragments / IDs (e.g., previously reported explicit cover IDs)
const BLOCKED_IMAGE_URL_RE = /(?:bx172768|\/hentai\/|\/nsfw\/|\/adult\/|\/ecchi\/|\/eroge\/|fakku\.|dlsite\.|fanza\.|nhentai\.|hanime\.|hitomi\.|e-hentai\.|exhentai\.|gelbooru\.|rule34\.|danbooru\.)/i;

// Explicit / adult article filter (English + Arabic)
const EXPLICIT_ARTICLE_RE = /\b(hentai|eroge|erotic|erotica|ecchi|nsfw|18\+|r-?18|porn|porno|pornography|nude|nudity|naked|gravure|doujinshi|fanza|dlsite|fakku|h-game|adult\s+(?:manga|anime|game|video|novel)|sex\s+scene|stripper|fetish|bdsm|bondage|netorare|ahegao|oppai|panties|pantyshot|lingerie\s+photobook|bikini\s+photobook)\b|(?:إباحي|إباحية|اباحي|اباحية|هنتاي|ايتشي|إيتشي|عري|عارية|عاري|للبالغين\s*فقط|\+18)/i;

const STOP_WORDS = new Set([
  "the", "a", "an", "of", "in", "on", "to", "for", "is", "are", "was", "be",
  "with", "and", "or", "by", "at", "from", "its", "it", "as", "into", "about",
  "anime", "manga", "season", "part", "movie", "film", "series", "review",
  "tv", "ova", "new", "episode", "volume", "chapter", "news", "teaser", "trailer",
]);

export function isBlockedNewsImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  return BLOCKED_IMAGE_URL_RE.test(rawUrl.trim());
}

export function isExplicitNewsArticle(article) {
  if (!article || typeof article !== "object") return false;
  const hay = [
    article.title,
    article.originalTitle,
    article.description,
    article.category,
    article.url,
  ]
    .filter(Boolean)
    .join(" ");
  return EXPLICIT_ARTICLE_RE.test(hay);
}

function tokenizeTitle(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

export function hasSufficientTitleOverlap(subject, candidateTitles) {
  const subjTokens = tokenizeTitle(subject);
  if (subjTokens.length === 0) return false;
  const subjSet = new Set(subjTokens);

  for (const cand of candidateTitles) {
    if (!cand) continue;
    const candTokens = tokenizeTitle(cand);
    if (candTokens.length === 0) continue;
    let matches = 0;
    for (const t of candTokens) {
      if (subjSet.has(t)) matches++;
    }
    if (matches === 0) continue;
    const ratioSubj = matches / subjSet.size;
    const ratioCand = matches / new Set(candTokens).size;
    // Require either >= 2 matching meaningful words OR >= 50% overlap on shorter side
    if (matches >= 2 || (Math.min(subjSet.size, candTokens.length) === 1 && matches === 1) || Math.max(ratioSubj, ratioCand) >= 0.5) {
      return true;
    }
  }
  return false;
}

export function isSafeAniListMedia(media, expectedSubject = "") {
  if (!media || typeof media !== "object") return false;
  if (media.isAdult === true) return false;

  const genres = Array.isArray(media.genres) ? media.genres : [];
  for (const g of genres) {
    if (BLOCKED_GENRES.has(String(g || "").trim().toLowerCase())) {
      return false;
    }
  }

  const tags = Array.isArray(media.tags) ? media.tags : [];
  for (const tag of tags) {
    if (!tag) continue;
    if (tag.isAdult === true) return false;
    const name = String(tag.name || "").trim().toLowerCase();
    const rank = Number(tag.rank ?? 100);
    if (!name) continue;
    if (rank >= 35 && BLOCKED_TAG_KEYWORDS.some((kw) => name.includes(kw))) {
      return false;
    }
  }

  const candidateUrls = [media.bannerImage, media.coverImage?.extraLarge, media.coverImage?.large].filter(Boolean);
  if (candidateUrls.some((u) => isBlockedNewsImageUrl(u))) {
    return false;
  }

  if (expectedSubject) {
    const titles = [media.title?.romaji, media.title?.english, media.title?.native].filter(Boolean);
    if (!hasSufficientTitleOverlap(expectedSubject, titles)) {
      return false;
    }
  }

  return true;
}
