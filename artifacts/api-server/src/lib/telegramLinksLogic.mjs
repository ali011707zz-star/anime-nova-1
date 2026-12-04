export const DEFAULT_PUBLIC_SITE_ORIGIN = "https://anime-nova.top";

function normalizeOrigin(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (!parsed.hostname) return "";
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "";
  }
}

export function getPublicSiteOrigin(env = process.env) {
  const fromPublic = normalizeOrigin(env?.NOVA_PUBLIC_URL);
  if (fromPublic) return fromPublic;
  const fromDomain = normalizeOrigin(env?.APP_DOMAIN);
  if (fromDomain) return fromDomain;
  return DEFAULT_PUBLIC_SITE_ORIGIN;
}

export function getPublicApkUrl(env = process.env) {
  return `${getPublicSiteOrigin(env)}/Anime-Nova.apk`;
}

export function formatAssetLinksCertSha256(rawHex) {
  const clean = String(rawHex || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (clean.length !== 64) return "";
  return clean.match(/.{2}/g).join(":");
}

export function buildAndroidAssetLinks({ packageNames = [], sha256CertFingerprints = [] } = {}) {
  const formattedCerts = Array.from(
    new Set(
      (Array.isArray(sha256CertFingerprints) ? sha256CertFingerprints : [])
        .map((c) => formatAssetLinksCertSha256(c))
        .filter(Boolean),
    ),
  );
  if (!formattedCerts.length) return [];

  const uniquePackages = Array.from(
    new Set(
      (Array.isArray(packageNames) ? packageNames : [])
        .map((p) => String(p || "").trim())
        .filter(Boolean),
    ),
  );

  return uniquePackages.map((packageName) => ({
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: packageName,
      sha256_cert_fingerprints: formattedCerts,
    },
  }));
}

export function buildTelegramEpisodeWatchUrl(anilistId, ep, meta = undefined, env = process.env) {
  const base = getPublicSiteOrigin(env);
  const numericId = Number(anilistId);
  if (Number.isFinite(numericId) && numericId > 0) {
    const safeEp = Math.max(1, Number(ep) || 1);
    const useAniListId = meta?.hasRealAniListId === false ? 0 : numericId;
    const qs = new URLSearchParams({
      anime: String(useAniListId),
      anilistId: String(useAniListId),
      ep: String(safeEp),
      totalEps: String(safeEp),
      fromLatest: "1",
    });
    const asId =
      meta?.anslayerId && Number(meta.anslayerId) > 0
        ? Number(meta.anslayerId)
        : useAniListId === 0
          ? numericId
          : 0;
    if (asId > 0) qs.set("anslayerId", String(asId));
    const titleVal = String(meta?.romaji || meta?.english || "").trim();
    const engVal = String(meta?.english || "").trim();
    if (titleVal) qs.set("title", titleVal);
    if (engVal) qs.set("english", engVal);
    if (meta?.site) qs.set("site", String(meta.site).trim());
    if (meta?.isDonghua) qs.set("isDonghua", "1");
    return `${base}/watch?${qs.toString()}`;
  }
  return base;
}

export function buildTelegramDubbedWatchUrl(item, env = process.env) {
  const base = getPublicSiteOrigin(env);
  if (!item || typeof item !== "object") return `${base}/dubbed`;

  const kind = String(item.dubbedKind || item.source || "").trim().toLowerCase();
  const title = String(item.titleAr || item.name || "").trim();
  const isMovie = Boolean(item.isMovie);
  const epNum = Math.max(1, Number(item.episode || 1) || 1);

  if (kind === "dubbed-anime" || item.dubbedSlug) {
    const slug = String(item.dubbedSlug || item.slug || item.id || "").replace(/^az:/i, "").trim();
    if (slug) {
      const qs = new URLSearchParams();
      if (!isMovie) qs.set("autoPlayEp", String(epNum));
      else qs.set("isMovie", "1");
      if (title) qs.set("title", title);
      return `${base}/dubbed-anime/episodes/${encodeURIComponent(slug)}?${qs.toString()}`;
    }
  }

  if (kind === "aw-dubbed" || item.awKey || item.awSeries) {
    const awKey = String(item.awKey || item.id || "").trim();
    const awSeries = String(item.awSeries || "").trim();
    const keyPart = awKey || awSeries;
    if (keyPart) {
      const qs = new URLSearchParams({
        ep: String(epNum),
        autoPlayEp: String(epNum),
      });
      if (awSeries) qs.set("awSeries", awSeries);
      if (isMovie) qs.set("isMovie", "1");
      if (title) qs.set("title", title);
      return `${base}/aw-dubbed/${encodeURIComponent(keyPart)}?${qs.toString()}`;
    }
  }

  const sd2Slug = String(item.sd2Slug || "").replace(/^sd2:/i, "").trim();
  if (sd2Slug) {
    const qs = new URLSearchParams({
      provider: "sd2",
      slug: sd2Slug,
      ep: String(epNum),
      autoPlayEp: String(epNum),
    });
    if (isMovie) qs.set("isMovie", "1");
    if (title) qs.set("title", title);
    return `${base}/dubbed/${encodeURIComponent(sd2Slug)}?${qs.toString()}`;
  }

  const provider = String(item.provider || "").trim().toLowerCase();
  const showId = String(item.showId || item.id || "").trim();
  if ((provider === "sp" || provider === "carateen") && showId) {
    const qs = new URLSearchParams({
      provider,
      showId,
      ep: String(epNum),
      autoPlayEp: String(epNum),
    });
    if (item.episodeId || item.epId) qs.set("autoPlayEpId", String(item.episodeId || item.epId).trim());
    if (isMovie) qs.set("isMovie", "1");
    if (title) qs.set("title", title);
    return `${base}/dubbed/${encodeURIComponent(showId)}?${qs.toString()}`;
  }

  return `${base}/dubbed`;
}

export function buildTelegramMangaWatchUrl(item, env = process.env) {
  const base = getPublicSiteOrigin(env);
  const mangaId = String(item?.id || item?.mangaId || "").trim();
  if (!mangaId) return `${base}/manga`;
  const chNum = Number(item?.latestChapter || item?.chapter || 0);
  const qs = new URLSearchParams();
  if (Number.isFinite(chNum) && chNum > 0) qs.set("jumpChapter", String(chNum));
  const title = String(item?.arabicTitle || item?.title || "").trim();
  if (title) qs.set("title", title);
  const query = qs.toString();
  return query
    ? `${base}/manga/${encodeURIComponent(mangaId)}?${query}`
    : `${base}/manga/${encodeURIComponent(mangaId)}`;
}
