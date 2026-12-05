/**
 * Pure routing resolver for mobile push notifications.
 * Guarantees that tapping any notification (Anime, Donghua, Manga/Manhwa,
 * Dubbed Anime, AW Dubbed, SD2, Spacetoon, Carateen, Animation, StarDima)
 * navigates directly to the target episode or chapter whenever available.
 */

export function resolveNotificationRouteTarget(rawData) {
  if (!rawData || typeof rawData !== "object") return null;

  const contentKind = String(rawData.contentKind || rawData.kind || "").trim().toLowerCase();
  const category = String(rawData.category || "").trim().toLowerCase();
  const title = String(rawData.title || "").trim();
  const poster = String(rawData.poster || "").trim();
  const epRaw = rawData.episode ?? rawData.ep;
  const episodeNum = Number(epRaw || 0);
  const hasEpisode = Number.isFinite(episodeNum) && episodeNum > 0;
  const epId = String(rawData.epId || rawData.episodeId || "").trim();

  const type = String(rawData.type || "").trim().toLowerCase();

  // 0a. Anime News -> open News tab directly
  if (type === "anime-news" || contentKind === "news" || category === "news") {
    return {
      kind: "string",
      href: "/(tabs)/news",
    };
  }

  // 0b. Comment replies & mentions -> open comments screen on the exact thread
  if (type === "comment-reply" || type === "comment-mention" || contentKind === "comment") {
    const commentAnimeId = Number(rawData.animeId || 0);
    const tmdbId = String(rawData.tmdbId || "").trim();
    const commentId = String(rawData.commentId || "").trim();
    return {
      kind: "object",
      pathname: "/comments",
      params: {
        ...(commentAnimeId > 0 ? { animeId: String(commentAnimeId) } : {}),
        ...(tmdbId ? { tmdbId } : {}),
        ...(hasEpisode ? { ep: String(episodeNum) } : {}),
        ...(commentId ? { commentId, highlightId: commentId } : {}),
        ...(title ? { title } : {}),
      },
    };
  }

  // 1. Manga / Manhwa / Manhua -> open manga screen & jump directly into chapter reader
  if (
    contentKind === "manga" ||
    contentKind === "manhwa" ||
    contentKind === "manhua" ||
    category === "manga" ||
    rawData.mangaId
  ) {
    const mangaId = String(rawData.mangaId || rawData.contentKey || "").trim();
    if (mangaId) {
      const chapter = String(rawData.chapter || (hasEpisode ? String(episodeNum) : "")).trim();
      const chapterSlug = String(rawData.chapterSlug || "").trim();
      return {
        kind: "object",
        pathname: "/manga/[id]",
        params: {
          id: mangaId,
          ...(title ? { title } : {}),
          ...(poster ? { cover: poster } : {}),
          ...(chapter ? { jumpChapter: chapter } : {}),
          ...(chapterSlug ? { jumpChapterSlug: chapterSlug } : {}),
        },
      };
    }
  }

  // 2. Animation (TMDB Movies / Shows) -> directly open player if movie/episode, else detail with autoPlay
  if (contentKind === "animation" && (rawData.tmdbId || rawData.contentKey)) {
    const rawKey = String(rawData.tmdbId || rawData.contentKey || "").trim();
    const cleanedId = rawKey.replace(/^(movie|tv):/i, "");
    const mediaType = String(rawData.mediaType || (rawKey.toLowerCase().startsWith("tv:") ? "tv" : "movie")).toLowerCase() === "tv"
      ? "tv"
      : "movie";
    const season = Number(rawData.season || 1) || 1;
    const ep = hasEpisode ? episodeNum : 1;
    if (cleanedId) {
      if (rawData.autoPlay === "1" || rawData.autoPlay === true || mediaType === "movie" || hasEpisode) {
        return {
          kind: "string",
          href: `/animation/watch?id=${encodeURIComponent(cleanedId)}&type=${mediaType}&ep=${ep}&season=${season}&title=${encodeURIComponent(title)}&poster=${encodeURIComponent(poster)}`,
        };
      }
      return {
        kind: "object",
        pathname: "/animation/[type]/[id]",
        params: {
          type: mediaType,
          id: cleanedId,
          autoPlay: "1",
        },
      };
    }
  }

  // 3. Dubbed Anime (AZ) -> directly open episodes screen with autoPlayEp so playback launches immediately
  if (contentKind === "dubbed-anime" && (rawData.slug || rawData.contentKey)) {
    const slug = String(rawData.slug || rawData.contentKey).replace(/^az:/i, "").trim();
    if (slug) {
      return {
        kind: "object",
        pathname: "/dubbed-anime/episodes/[slug]",
        params: {
          slug,
          ...(title ? { title } : {}),
          ...(poster ? { poster } : {}),
          ...(hasEpisode ? { autoPlayEp: String(episodeNum) } : {}),
        },
      };
    }
  }

  // 4. AW Dubbed -> if awSeries + episode exist, launch /watch directly! Otherwise /aw-dubbed/[key] with autoPlayEp
  if (contentKind === "aw-dubbed" && (rawData.awSeries || rawData.awKey || rawData.contentKey)) {
    const awSeries = String(rawData.awSeries || "").trim();
    const awKey = String(rawData.awKey || rawData.contentKey || "").trim();
    if (awSeries && hasEpisode) {
      return {
        kind: "object",
        pathname: "/watch",
        params: {
          mode: "aw-dubbed",
          awSeries,
          ep: String(episodeNum),
          title,
          titleAr: title,
          awSeasonLabel: "الحلقات",
          awSeasonIndex: "0",
          cover: poster ? encodeURIComponent(poster) : "",
          awKey: awKey ? encodeURIComponent(awKey) : "",
        },
      };
    }
    if (awKey) {
      return {
        kind: "object",
        pathname: "/aw-dubbed/[key]",
        params: {
          key: awKey,
          ...(title ? { title } : {}),
          ...(poster ? { poster } : {}),
          ...(awSeries ? { awSeries } : {}),
          ...(hasEpisode ? { autoPlayEp: String(episodeNum) } : {}),
        },
      };
    }
  }

  // 5. Dubbed / Cartoon (Spacetoon, Carateen, SD2) -> open /dubbed/[id] with autoPlayEp/autoPlayEpId
  if (contentKind === "dubbed" && (rawData.showId || rawData.sd2Slug || rawData.contentKey)) {
    const rawKey = String(rawData.contentKey || "").trim();
    const spOrCrMatch = rawKey.match(/^(sp|carateen):([0-9]+)$/i);
    const explicitProvider = String(rawData.provider || "").trim().toLowerCase();
    if (explicitProvider === "sp" || explicitProvider === "carateen" || spOrCrMatch) {
      const provider = (
        explicitProvider === "sp" || explicitProvider === "carateen"
          ? explicitProvider
          : spOrCrMatch[1].toLowerCase()
      );
      const showId = String(rawData.showId || spOrCrMatch?.[2] || rawKey).trim();
      return {
        kind: "object",
        pathname: "/dubbed/[id]",
        params: {
          id: showId,
          provider,
          showId,
          ...(title ? { title } : {}),
          ...(poster ? { img: poster } : {}),
          ...(hasEpisode ? { autoPlayEp: String(episodeNum) } : {}),
          ...(epId ? { autoPlayEpId: epId } : {}),
        },
      };
    }
    const sd2Slug = String(rawData.sd2Slug || rawData.contentKey).replace(/^sd2:/i, "").trim();
    return {
      kind: "object",
      pathname: "/dubbed/[id]",
      params: {
        id: sd2Slug,
        ...(title ? { title } : {}),
        ...(poster ? { img: poster } : {}),
        provider: "sd2",
        slug: sd2Slug,
        ...(rawData.isMovie ? { isMovie: String(rawData.isMovie) } : {}),
        ...(hasEpisode ? { autoPlayEp: String(episodeNum) } : {}),
        ...(epId ? { autoPlayEpId: epId } : {}),
      },
    };
  }

  // 6. StarDima
  if (contentKind === "stardima" && (rawData.providerTitleId || rawData.contentKey)) {
    return {
      kind: "object",
      pathname: "/stardima-title",
      params: {
        providerTitleId: String(rawData.providerTitleId || rawData.contentKey),
        ...(hasEpisode ? { autoPlayEp: String(episodeNum) } : {}),
      },
    };
  }

  // 7. Anime & Chinese Donghua -> open /watch directly at the episode!
  const animeId = Number(rawData.animeId || 0);
  if (animeId > 0) {
    const isDonghua =
      contentKind === "donghua" ||
      category === "donghua" ||
      rawData.isDonghua === true ||
      rawData.isDonghua === "1" ||
      rawData.isDonghua === "true";

    if (hasEpisode) {
      const romaji = String(rawData.romaji || title || "");
      const english = String(rawData.english || title || "");
      return {
        kind: "string",
        href:
          `/watch?anime=${animeId}&anilistId=${animeId}&ep=${episodeNum}&totalEps=${episodeNum}` +
          `&title=${encodeURIComponent(romaji)}&english=${encodeURIComponent(english)}&fromLatest=1` +
          `${isDonghua ? "&isDonghua=1" : ""}` +
          `${poster ? `&cover=${encodeURIComponent(poster)}` : ""}`,
      };
    }
    return {
      kind: "object",
      pathname: "/anime/[id]",
      params: {
        id: String(animeId),
        ...(title ? { title } : {}),
        ...(poster ? { cover: poster } : {}),
      },
    };
  }

  return null;
}
