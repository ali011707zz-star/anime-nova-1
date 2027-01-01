const BLOCKED_HOTLINK_HOSTS = [
  "sanime.net",
];

/**
 * Returns true if the poster URL belongs to an upstream host known to serve
 * anti-hotlink warning/placeholder banners when loaded from external domains.
 */
export function isBlockedHotlinkPoster(url) {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return BLOCKED_HOTLINK_HOSTS.some(
      (blocked) => host === blocked || host.endsWith("." + blocked),
    );
  } catch {
    const lower = trimmed.toLowerCase();
    return BLOCKED_HOTLINK_HOSTS.some((blocked) => lower.includes(blocked));
  }
}

/**
 * Replaces any blocked hotlink or missing cover URL with a clean AniList/MAL
 * cover from coverByAniListId (if available), or strips blocked URLs to ""
 * so third-party anti-hotlink warning images can never reach end users.
 */
export function sanitizeLatestEpisodeCovers(items, coverByAniListId = new Map()) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    if (!item || typeof item !== "object") return item;
    const rawCover = String(item.cover ?? item.poster ?? "").trim();
    const blocked = isBlockedHotlinkPoster(rawCover);
    const aniId = Number(item.anilistId || item.animeId || 0);
    const officialCover =
      aniId > 0 && coverByAniListId instanceof Map
        ? String(coverByAniListId.get(aniId) || "").trim()
        : "";

    let nextCover = rawCover;
    if (blocked || !rawCover) {
      nextCover = officialCover && !isBlockedHotlinkPoster(officialCover) ? officialCover : "";
    }

    if (nextCover === rawCover && !blocked) return item;
    const out = { ...item, cover: nextCover };
    if ("poster" in out) out.poster = nextCover;
    return out;
  });
}
