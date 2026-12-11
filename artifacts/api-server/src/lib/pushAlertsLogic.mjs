export const DEFAULT_LEGACY_CHANNEL_ID = "nova-new-episodes";
export const UPGRADED_ALERT_CHANNEL_ID = "nova-alerts-v3";
export const LIGHT_VIBRATION_TIMINGS = ["0s", "0.11s", "0.07s", "0.11s"];
export const DEFAULT_NOTIFICATION_POSTER_URL = "https://anime-nova.top/opengraph.jpg";
export const PUSH_CATEGORIES = ["anime", "donghua", "dubbed", "manga", "news"];
export const FILM_PUSH_CATEGORIES = ["film", "drama", "animation"];
const PUSH_CATEGORY_SET = new Set(PUSH_CATEGORIES);
const FILM_PUSH_CATEGORY_SET = new Set(FILM_PUSH_CATEGORIES);

export function pushCategoriesForScope(scope) {
  return scope === "film" ? FILM_PUSH_CATEGORIES : PUSH_CATEGORIES;
}
const CHANNEL_ID_RE = /^[a-z0-9_-]{3,48}$/i;

const OPEN_IMAGE_HOSTS = new Set([
  "anime-nova.top",
  "animenovaa.duckdns.org",
  "s4.anilist.co",
  "img.anili.st",
  "image.tmdb.org",
  "cdn.myanimelist.net",
  "media.kitsu.io",
  "cdn.anime-slayer.com",
]);

export function sanitizeChannelId(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return CHANNEL_ID_RE.test(trimmed) ? trimmed : null;
}

export function resolveDeviceChannelId(deviceChannelId, fallback = DEFAULT_LEGACY_CHANNEL_ID) {
  return sanitizeChannelId(deviceChannelId) || sanitizeChannelId(fallback) || DEFAULT_LEGACY_CHANNEL_ID;
}

export function normalizePushCategory(raw, scope = "anime") {
  if (typeof raw !== "string") return null;
  const k = raw.trim().toLowerCase();
  if (!k) return null;
  if (scope === "film") {
    if (k === "film" || k === "movie" || k === "film_new" || k === "movies") return "film";
    if (k === "drama" || k === "series" || k === "drama_episode" || k === "stardima" || k === "sd2") return "drama";
    if (k === "animation" || k === "animation_new" || k === "animation_episode") return "animation";
    return FILM_PUSH_CATEGORY_SET.has(k) ? k : null;
  }
  if (k === "anime_episode" || k === "anime") return "anime";
  if (k === "donghua" || k === "donghua_episode") return "donghua";
  if (
    k === "dubbed" ||
    k === "dubbed_episode" ||
    k === "dubbed-anime" ||
    k === "aw-dubbed" ||
    k === "aw_animation" ||
    k === "stardima" ||
    k === "sd2" ||
    k === "sp" ||
    k === "spacetoon" ||
    k === "carateen" ||
    k === "cartoon" ||
    k === "cartoon2" ||
    k === "animation" ||
    k === "animation_new"
  ) {
    return "dubbed";
  }
  if (k === "manga" || k === "manhwa" || k === "manhua" || k === "manga_chapter") return "manga";
  if (k === "news" || k === "anime_news" || k === "anime-news") return "news";
  return PUSH_CATEGORY_SET.has(k) ? k : null;
}

export function sanitizeMutedCategories(raw, scope = "anime") {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const cat = normalizePushCategory(item, scope);
    if (cat && !seen.has(cat)) {
      seen.add(cat);
      out.push(cat);
    }
  }
  return out;
}

export function isTokenMutedForCategory(mutedCategories, category, scope = "anime") {
  const cat = normalizePushCategory(category, scope);
  if (!cat || !Array.isArray(mutedCategories) || mutedCategories.length === 0) return false;
  return mutedCategories.some((item) => normalizePushCategory(item, scope) === cat);
}

export function resolvePublicNotificationPosterUrl(rawUrl, publicBase = "https://anime-nova.top") {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return undefined;
  const cleanBase = String(publicBase || "https://anime-nova.top").replace(/\/+$/, "");
  if (trimmed.startsWith("/")) {
    const abs = `${cleanBase}${trimmed}`;
    if (abs.includes("/api/push/poster")) return abs;
    return `${cleanBase}/api/push/poster?url=${encodeURIComponent(abs)}`;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "anime-nova.top" || host === "animenovaa.duckdns.org") {
    if (parsed.pathname === "/api/push/poster") return trimmed;
    // Wrap our own dubbed/sd2/carateen/animezid/news/tg-media proxies so WebP or >800KB images are always transcoded to JPEG for Android FCM
    if (
      /\.(?:webp|avif)(?:[?#]|$)/i.test(trimmed) ||
      parsed.pathname.includes("/dubbed/") ||
      parsed.pathname.includes("/news/image") ||
      parsed.pathname.includes("/tg-media/poster")
    ) {
      return `${cleanBase}/api/push/poster?url=${encodeURIComponent(trimmed)}`;
    }
    return trimmed;
  }
  const isWebpOrAvif = /\.(?:webp|avif)(?:[?#]|$)/i.test(parsed.pathname || "");
  if (parsed.protocol === "https:" && OPEN_IMAGE_HOSTS.has(host) && !isWebpOrAvif) {
    return trimmed;
  }
  return `${cleanBase}/api/push/poster?url=${encodeURIComponent(trimmed)}`;
}

export function parseCartoonAlertKey(contentKey) {
  const raw = String(contentKey || "").trim();
  if (!raw) return null;
  const spMatch = raw.match(/^sp:([0-9]+)$/i);
  if (spMatch) return { provider: "sp", showId: spMatch[1] };
  const crMatch = raw.match(/^carateen:([0-9]+)$/i);
  if (crMatch) return { provider: "carateen", showId: crMatch[1] };
  const sd2Match = raw.match(/^sd2:(.+)$/i);
  if (sd2Match && sd2Match[1].trim()) return { provider: "sd2", slug: sd2Match[1].trim() };
  return null;
}

export function detectNewEpisodesByWatermark(prevState, episodes) {
  const list = Array.isArray(episodes) ? episodes : [];
  const normalized = list
    .map((ep, idx) => {
      const epId = String(ep?.epId || ep?.id || "").trim();
      const num = Number(ep?.number || idx + 1);
      const safeNum = Number.isFinite(num) && num > 0 ? Math.trunc(num) : idx + 1;
      const key = epId || `num:${safeNum}`;
      return {
        key,
        epId: epId || null,
        number: safeNum,
        title: String(ep?.title || "").trim(),
        thumbnail: typeof ep?.thumbnail === "string" && /^https?:\/\//i.test(ep.thumbnail) ? ep.thumbnail : "",
      };
    });

  const allKeys = Array.from(new Set(normalized.map((e) => e.key)));
  const maxNumber = normalized.reduce((m, e) => Math.max(m, e.number), 0);
  const nextState = {
    knownIds: allKeys.slice(-500),
    maxNumber,
    count: normalized.length,
  };

  if (!prevState || !Array.isArray(prevState.knownIds) || prevState.knownIds.length === 0) {
    return { isSeed: true, newEpisodes: [], nextState };
  }

  const prevSet = new Set(prevState.knownIds.map((k) => String(k)));
  const newEpisodes = normalized.filter((e) => !prevSet.has(e.key));
  const mergedKeys = Array.from(new Set([...prevState.knownIds, ...allKeys])).slice(-500);
  return {
    isSeed: false,
    newEpisodes,
    nextState: {
      knownIds: mergedKeys,
      maxNumber: Math.max(Number(prevState.maxNumber || 0), maxNumber),
      count: normalized.length,
    },
  };
}

export function buildFcmAndroidConfig(payload) {
  const image = typeof payload?.richContent?.image === "string" && /^https?:\/\//i.test(payload.richContent.image)
    ? payload.richContent.image
    : undefined;
  const customSound = typeof payload?.sound === "string" && payload.sound.trim() && payload.sound.trim().toLowerCase() !== "default"
    ? payload.sound.trim()
    : undefined;
  const tag = typeof payload?.tag === "string" && payload.tag.trim()
    ? payload.tag.trim().slice(0, 80)
    : undefined;

  return {
    priority: "HIGH",
    ttl: "86400s",
    direct_boot_ok: true,
    notification: {
      channel_id: resolveDeviceChannelId(payload?.channelId, DEFAULT_LEGACY_CHANNEL_ID),
      ...(customSound ? { sound: customSound } : { default_sound: true }),
      default_vibrate_timings: false,
      vibrate_timings: [...LIGHT_VIBRATION_TIMINGS],
      default_light_settings: true,
      notification_priority: "PRIORITY_MAX",
      visibility: "PUBLIC",
      ...(tag ? { tag } : {}),
      ...(image ? { image } : {}),
    },
  };
}

function sanitizeEventKeyPart(raw, fallback = "item") {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-:.]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

export function buildAnimeOrDonghuaPushPayload(input) {
  const isDonghua = Boolean(input?.isDonghua);
  const animeId = Number(input?.animeId || 0);
  const episode = Math.max(1, Math.trunc(Number(input?.episode || 1) || 1));
  const displayTitle = String(input?.title || "أنمي").trim();
  const romaji = String(input?.romaji || displayTitle).trim();
  const english = String(input?.english || displayTitle).trim();
  const resolvedPoster = resolvePublicNotificationPosterUrl(input?.posterUrl);
  const eventKey = String(input?.eventKey || "").trim() || `episode:${animeId}:${episode}`;

  return {
    title: isDonghua ? "🐉 حلقة دونغهوا جديدة!" : "🌸 حلقة جديدة وصلت!",
    body: `✨ ${displayTitle}\n🎬 الحلقة ${episode}`,
    posterUrl: resolvedPoster,
    category: isDonghua ? "donghua" : "anime",
    eventKey,
    data: {
      type: "new-episode",
      contentKind: isDonghua ? "donghua" : "anime",
      ...(isDonghua ? { isDonghua: true } : {}),
      animeId,
      episode,
      title: displayTitle,
      romaji,
      english,
      poster: resolvedPoster || "",
    },
  };
}

export function buildMangaPushPayload(input) {
  const mangaId = String(input?.mangaId || input?.id || "").trim();
  const displayTitle = String(input?.titleAr || input?.title || "عمل جديد").trim();
  const rawTypeLabel = String(input?.typeLabel || "").trim();
  const rawSource = String(input?.source || "manga").trim().toLowerCase();
  const isManhua = rawTypeLabel === "مانها" || rawSource === "manhua";
  const isManhwa = !isManhua && (rawTypeLabel === "مانهوا" || rawSource === "manhwa");
  const typeLabel = isManhua ? "مانها" : isManhwa ? "مانهوا" : "مانجا";
  const rawChapter = Number(input?.chapter || 0);
  const chapter = Number.isFinite(rawChapter) && rawChapter > 0 ? rawChapter : 0;
  const chapterSlug = String(input?.chapterSlug || "").trim();
  const chapterLabel = String(input?.chapterLabel || "").trim();
  const resolvedPoster = resolvePublicNotificationPosterUrl(input?.posterUrl);
  const safeId = sanitizeEventKeyPart(mangaId || displayTitle, "manga");
  const chapterTag = chapter > 0 ? String(chapter) : sanitizeEventKeyPart(chapterLabel || chapterSlug, "new");
  const eventKey = String(input?.eventKey || "").trim() || `manga:${safeId}:${chapterTag}`;

  const title = chapter > 0 ? `📖 فصل جديد · ${typeLabel}` : `📚 عمل جديد · ${typeLabel}`;
  const detailLine = chapter > 0
    ? `📑 الفصل ${chapter} متاح الآن للقراءة`
    : chapterLabel
      ? `📑 ${chapterLabel} متاح الآن للقراءة`
      : "📑 متاح الآن للقراءة";

  return {
    title,
    body: `✨ ${displayTitle}\n${detailLine}`,
    posterUrl: resolvedPoster,
    category: "manga",
    eventKey,
    data: {
      type: "manga-chapter",
      contentKind: "manga",
      mangaId,
      contentKey: mangaId,
      source: isManhwa ? "manhwa" : "manga",
      ...(chapter > 0 ? { chapter } : {}),
      ...(chapterSlug ? { chapterSlug } : {}),
      title: displayTitle,
      poster: resolvedPoster || "",
    },
  };
}

export function buildDubbedPushPayload(input) {
  const rawKind = String(input?.contentKind || input?.dubbedKind || input?.source || "dubbed").trim().toLowerCase();
  const displayTitle = String(input?.titleAr || input?.title || "عمل مدبلج").trim();
  const rawEp = Number(input?.episode || 0);
  const episode = Number.isFinite(rawEp) && rawEp > 0 ? Math.trunc(rawEp) : 0;
  const isMovie = Boolean(input?.isMovie);
  const resolvedPoster = resolvePublicNotificationPosterUrl(input?.posterUrl);

  let resolvedContentKind = "dubbed";
  if (rawKind === "dubbed-anime") resolvedContentKind = "dubbed-anime";
  else if (rawKind === "aw-dubbed" || rawKind === "aw_animation") resolvedContentKind = "aw-dubbed";
  else if (rawKind === "stardima") resolvedContentKind = "stardima";
  else resolvedContentKind = "dubbed";

  const explicitProvider = String(input?.provider || "").trim().toLowerCase();
  const provider =
    explicitProvider === "sp" || explicitProvider === "carateen"
      ? explicitProvider
      : rawKind === "sp" || rawKind === "spacetoon"
        ? "sp"
        : rawKind === "carateen"
          ? "carateen"
          : "";

  const slug = String(input?.slug || input?.dubbedSlug || "").trim();
  const awKey = String(input?.awKey || "").trim();
  const awSeries = String(input?.awSeries || "").trim();
  const sd2Slug = String(input?.sd2Slug || "").trim().replace(/^sd2:/i, "");
  const showId = String(input?.showId || "").trim();
  const epId = String(input?.epId || "").trim();
  const providerTitleId = String(input?.providerTitleId || "").trim();

  let contentKey = String(input?.contentKey || "").trim();
  if (!contentKey) {
    if (resolvedContentKind === "dubbed-anime") contentKey = slug;
    else if (resolvedContentKind === "aw-dubbed") contentKey = awKey;
    else if (resolvedContentKind === "stardima") contentKey = providerTitleId;
    else if (provider && showId) contentKey = `${provider}:${showId}`;
    else if (sd2Slug) contentKey = `sd2:${sd2Slug}`;
    else contentKey = displayTitle;
  }

  const defaultSectionLabel =
    resolvedContentKind === "dubbed-anime"
      ? "أنمي مدبلج"
      : resolvedContentKind === "aw-dubbed"
        ? "أنيميشن مدبلج"
        : provider === "sp"
          ? "سبيستون / كرتون"
          : provider === "carateen"
            ? "كرتون"
            : "كرتون مدبلج";
  const sectionLabel = String(input?.sectionLabel || defaultSectionLabel).trim() || defaultSectionLabel;
  const isCartoonSection =
    provider === "sp" ||
    provider === "carateen" ||
    rawKind === "sd2" ||
    rawKind === "cartoon" ||
    rawKind === "cartoon2" ||
    sectionLabel.includes("كرتون") ||
    sectionLabel.includes("سبيستون");

  const title = isMovie
    ? (isCartoonSection ? "🎬 فيلم كرتون مدبلج جديد!" : "🎬 فيلم مدبلج جديد!")
    : episode > 0
      ? (isCartoonSection ? "📺 حلقة كرتون جديدة!" : "🎙️ حلقة مدبلجة جديدة!")
      : (isCartoonSection ? "📺 كرتون جديد متاح الآن!" : "🎙️ عمل مدبلج جديد!");

  const detailLine = isMovie
    ? `🎬 ${sectionLabel} · فيلم متاح الآن`
    : episode > 0
      ? `🎬 ${sectionLabel} · الحلقة ${episode}`
      : `🎬 ${sectionLabel} · متاح الآن للمشاهدة`;

  const safeKey = sanitizeEventKeyPart(contentKey || displayTitle, "dubbed");
  const epTag = isMovie ? "movie" : episode > 0 ? String(episode) : "new";
  const eventKey = String(input?.eventKey || "").trim() || `dubbed:${resolvedContentKind}:${safeKey}:${epTag}`;

  const routeData = {
    ...(slug ? { slug } : {}),
    ...(awKey ? { awKey } : {}),
    ...(awSeries ? { awSeries } : {}),
    ...(sd2Slug ? { sd2Slug } : {}),
    ...(provider ? { provider } : {}),
    ...(showId ? { showId } : {}),
    ...(epId ? { epId } : {}),
    ...(providerTitleId ? { providerTitleId } : {}),
    ...(isMovie ? { isMovie: "1" } : {}),
  };

  return {
    title,
    body: `✨ ${displayTitle}\n${detailLine}`,
    posterUrl: resolvedPoster,
    category: "dubbed",
    eventKey,
    data: {
      type: "dubbed-episode",
      contentKind: resolvedContentKind,
      contentKey,
      ...(episode > 0 ? { episode } : {}),
      title: displayTitle,
      poster: resolvedPoster || "",
      ...routeData,
    },
  };
}

export function buildNewsPushPayload(input) {
  const newsId = String(input?.newsId || input?.id || "").trim();
  const headline = String(input?.title || "خبر أنمي جديد").trim().slice(0, 140);
  const summary = String(input?.summary || input?.description || "تفاصيل جديدة في عالم الأنمي — اضغط للقراءة").trim().slice(0, 200);
  const resolvedPoster = resolvePublicNotificationPosterUrl(input?.posterUrl) || DEFAULT_NOTIFICATION_POSTER_URL;
  const safeId = sanitizeEventKeyPart(newsId || headline, "news");
  const eventKey = String(input?.eventKey || "").trim() || `news:${safeId}`;

  return {
    title: "📰 خبر جديد في عالم الأنمي!",
    body: summary ? `✨ ${headline}\n${summary}` : `✨ ${headline}`,
    posterUrl: resolvedPoster,
    category: "news",
    eventKey,
    data: {
      type: "anime-news",
      contentKind: "news",
      ...(newsId ? { newsId } : {}),
      title: headline,
      poster: resolvedPoster,
    },
  };
}
