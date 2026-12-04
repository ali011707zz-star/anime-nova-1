/**
 * Pure deep-link resolver for incoming HTTPS App Links & custom-scheme URLs
 * (e.g., tapping a Telegram episode link on https://anime-nova.top/watch?...).
 */

const ALLOWED_WEB_HOSTS = new Set([
  "anime-nova.top",
  "www.anime-nova.top",
  "animenovaa.duckdns.org",
]);

function safeDecode(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function positiveIntString(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : "";
}

function isIgnoredPath(pathname) {
  const lower = pathname.toLowerCase();
  if (!lower || lower === "/") return true;
  if (lower.startsWith("/oauth2redirect") || lower.startsWith("/auth")) return true;
  if (lower.startsWith("/api/") || lower.startsWith("/.well-known/")) return true;
  if (lower === "/app" || lower === "/download" || lower.endsWith(".apk")) return true;
  return false;
}

export function resolveIncomingAppUrl(rawUrl) {
  const input = String(rawUrl || "").trim();
  if (!input) return null;

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  let pathname = parsed.pathname || "/";

  if (protocol === "https:" || protocol === "http:") {
    if (!ALLOWED_WEB_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
  } else if (protocol === "animenova:" || protocol.startsWith("com.googleusercontent.apps.")) {
    // Custom scheme: e.g. animenova://watch?anime=21&ep=1122
    const hostPart = parsed.hostname ? `/${parsed.hostname}` : "";
    pathname = `${hostPart}${parsed.pathname || ""}`;
  } else {
    return null;
  }

  // Strip /nova-mobile prefix if present and collapse trailing slashes
  pathname = pathname.replace(/^\/nova-mobile(?=\/|$)/i, "") || "/";
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, "");

  if (isIgnoredPath(pathname)) return null;

  const sp = parsed.searchParams;
  // Never hijack OAuth callback query strings
  if (sp.has("code") && (sp.has("state") || sp.has("scope"))) return null;

  // 1. Direct /watch?... (Anime, Donghua, AW Dubbed)
  if (pathname === "/watch") {
    const mode = String(sp.get("mode") || "").trim();
    if (mode === "aw-dubbed") {
      const awSeries = String(sp.get("awSeries") || "").trim();
      const ep = positiveIntString(sp.get("ep") || sp.get("autoPlayEp") || "1") || "1";
      if (!awSeries) return null;
      const title = String(sp.get("title") || sp.get("titleAr") || "").trim();
      const cover = String(sp.get("cover") || "").trim();
      const awKey = String(sp.get("awKey") || "").trim();
      return {
        kind: "object",
        pathname: "/watch",
        params: {
          mode: "aw-dubbed",
          awSeries,
          ep,
          title,
          titleAr: String(sp.get("titleAr") || title).trim(),
          awSeasonLabel: String(sp.get("awSeasonLabel") || "الحلقات").trim(),
          awSeasonIndex: String(sp.get("awSeasonIndex") || "0").trim(),
          ...(cover ? { cover } : {}),
          ...(awKey ? { awKey } : {}),
        },
      };
    }

    const anime = String(sp.get("anime") || sp.get("anilistId") || "0").trim();
    const anilistId = String(sp.get("anilistId") || sp.get("anime") || "0").trim();
    const anslayerId = String(sp.get("anslayerId") || "").trim();
    if ((!anime || anime === "0") && (!anilistId || anilistId === "0") && !anslayerId) {
      return null;
    }

    const ep = positiveIntString(sp.get("ep") || "1") || "1";
    const totalEps = positiveIntString(sp.get("totalEps") || ep) || ep;
    const out = new URLSearchParams({
      anime: anime || "0",
      anilistId: anilistId || "0",
      ep,
      totalEps,
      fromLatest: sp.get("fromLatest") === "0" ? "0" : "1",
    });
    for (const key of ["anslayerId", "title", "english", "site", "isDonghua", "cover", "titleAr"]) {
      const val = String(sp.get(key) || "").trim();
      if (val) out.set(key, val);
    }
    return {
      kind: "string",
      href: `/watch?${out.toString()}`,
    };
  }

  // 2. /watch/:id?ep=N (short watch URL)
  const watchByIdMatch = pathname.match(/^\/watch\/([0-9]+)$/i);
  if (watchByIdMatch) {
    const id = watchByIdMatch[1];
    const ep = positiveIntString(sp.get("ep") || "1") || "1";
    const totalEps = positiveIntString(sp.get("totalEps") || ep) || ep;
    const out = new URLSearchParams({
      anime: id,
      anilistId: id,
      ep,
      totalEps,
      fromLatest: "1",
    });
    for (const key of ["anslayerId", "title", "english", "site", "isDonghua", "cover", "titleAr"]) {
      const val = String(sp.get(key) || "").trim();
      if (val) out.set(key, val);
    }
    return {
      kind: "string",
      href: `/watch?${out.toString()}`,
    };
  }

  // 3. /anime/:id
  const animeMatch = pathname.match(/^\/anime\/([0-9]+)$/i);
  if (animeMatch) {
    const id = animeMatch[1];
    const title = String(sp.get("title") || "").trim();
    const cover = String(sp.get("cover") || "").trim();
    return {
      kind: "object",
      pathname: "/anime/[id]",
      params: {
        id,
        ...(title ? { title } : {}),
        ...(cover ? { cover } : {}),
      },
    };
  }

  // 4. /dubbed-anime/episodes/:slug or /dubbed-anime/:slug
  const dubbedAnimeMatch = pathname.match(/^\/dubbed-anime(?:\/episodes)?\/([^/]+)$/i);
  if (dubbedAnimeMatch) {
    const slug = safeDecode(dubbedAnimeMatch[1]).replace(/^az:/i, "");
    if (!slug) return null;
    const ep = positiveIntString(sp.get("autoPlayEp") || sp.get("ep"));
    const title = String(sp.get("title") || "").trim();
    const poster = String(sp.get("poster") || sp.get("cover") || "").trim();
    return {
      kind: "object",
      pathname: "/dubbed-anime/episodes/[slug]",
      params: {
        slug,
        ...(title ? { title } : {}),
        ...(poster ? { poster } : {}),
        ...(ep ? { autoPlayEp: ep } : {}),
      },
    };
  }

  // 5. /aw-dubbed/:key or /aw-dubbed/watch
  const awDubbedMatch = pathname.match(/^\/aw-dubbed\/([^/]+)$/i);
  if (awDubbedMatch) {
    const rawSegment = safeDecode(awDubbedMatch[1]);
    const isWatchPath = rawSegment.toLowerCase() === "watch";
    const awKey = isWatchPath ? String(sp.get("awKey") || sp.get("key") || "").trim() : rawSegment;
    const awSeries = String(sp.get("awSeries") || sp.get("series") || "").trim();
    const ep = positiveIntString(sp.get("autoPlayEp") || sp.get("ep"));
    const title = String(sp.get("title") || "").trim();
    const poster = String(sp.get("poster") || sp.get("cover") || "").trim();

    if (awSeries && ep) {
      return {
        kind: "object",
        pathname: "/watch",
        params: {
          mode: "aw-dubbed",
          awSeries,
          ep,
          title,
          titleAr: title,
          awSeasonLabel: "الحلقات",
          awSeasonIndex: "0",
          ...(poster ? { cover: encodeURIComponent(poster) } : {}),
          ...(awKey ? { awKey: encodeURIComponent(awKey) } : {}),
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
          ...(ep ? { autoPlayEp: ep } : {}),
        },
      };
    }
    return null;
  }

  // 6. /dubbed/:id or /dubbed/watch (SD2, Spacetoon, Carateen)
  const dubbedMatch = pathname.match(/^\/dubbed\/([^/]+)$/i);
  if (dubbedMatch) {
    const rawSegment = safeDecode(dubbedMatch[1]);
    const isWatchPath = rawSegment.toLowerCase() === "watch";
    const provider = String(sp.get("provider") || "").trim().toLowerCase();
    const showId = String(sp.get("showId") || sp.get("slug") || (isWatchPath ? "" : rawSegment)).trim();
    if (!showId) return null;

    const ep = positiveIntString(sp.get("autoPlayEp") || sp.get("ep"));
    const epId = String(sp.get("autoPlayEpId") || sp.get("episodeId") || sp.get("epId") || "").trim();
    const title = String(sp.get("title") || "").trim();
    const img = String(sp.get("img") || sp.get("poster") || "").trim();
    const isMovie = String(sp.get("isMovie") || "").trim();

    if (provider === "sp" || provider === "carateen") {
      return {
        kind: "object",
        pathname: "/dubbed/[id]",
        params: {
          id: showId,
          provider,
          showId,
          ...(title ? { title } : {}),
          ...(img ? { img } : {}),
          ...(isMovie ? { isMovie } : {}),
          ...(ep ? { autoPlayEp: ep } : {}),
          ...(epId ? { autoPlayEpId: epId } : {}),
        },
      };
    }

    const sd2Slug = showId.replace(/^sd2:/i, "");
    return {
      kind: "object",
      pathname: "/dubbed/[id]",
      params: {
        id: sd2Slug,
        provider: provider || "sd2",
        slug: sd2Slug,
        ...(title ? { title } : {}),
        ...(img ? { img } : {}),
        ...(isMovie ? { isMovie } : {}),
        ...(ep ? { autoPlayEp: ep } : {}),
        ...(epId ? { autoPlayEpId: epId } : {}),
      },
    };
  }

  // 7. /manga/:id
  const mangaMatch = pathname.match(/^\/manga\/([^/]+)$/i);
  if (mangaMatch) {
    const id = safeDecode(mangaMatch[1]);
    if (!id) return null;
    const jumpChapter = String(sp.get("jumpChapter") || sp.get("chapter") || "").trim();
    const jumpChapterSlug = String(sp.get("jumpChapterSlug") || sp.get("chapterSlug") || "").trim();
    const title = String(sp.get("title") || "").trim();
    const cover = String(sp.get("cover") || "").trim();
    return {
      kind: "object",
      pathname: "/manga/[id]",
      params: {
        id,
        ...(title ? { title } : {}),
        ...(cover ? { cover } : {}),
        ...(jumpChapter ? { jumpChapter } : {}),
        ...(jumpChapterSlug ? { jumpChapterSlug } : {}),
      },
    };
  }

  // 8. /stardima/title/:providerTitleId
  const stardimaMatch = pathname.match(/^\/stardima\/title\/([^/]+)$/i);
  if (stardimaMatch) {
    const providerTitleId = safeDecode(stardimaMatch[1]);
    if (!providerTitleId) return null;
    const ep = positiveIntString(sp.get("autoPlayEp") || sp.get("ep"));
    return {
      kind: "object",
      pathname: "/stardima-title",
      params: {
        providerTitleId,
        ...(ep ? { autoPlayEp: ep } : {}),
      },
    };
  }

  // 9. /tv or /settings?openTvLink=1 (TV QR code / device linking)
  if (pathname.toLowerCase() === "/tv" || (pathname.toLowerCase() === "/settings" && (sp.get("openTvLink") === "1" || sp.has("tvCode")))) {
    const rawCode = String(sp.get("code") || sp.get("tvCode") || "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/\D/g, "")
      .slice(0, 6);
    return {
      kind: "object",
      pathname: "/settings",
      params: {
        openTvLink: "1",
        ...(rawCode.length === 6 ? { tvCode: rawCode } : {}),
      },
    };
  }

  return null;
}
