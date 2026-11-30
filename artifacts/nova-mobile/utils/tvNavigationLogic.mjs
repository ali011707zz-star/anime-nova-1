/**
 * Pure, testable TV navigation & latest-episodes deduplication logic.
 */

function normalizeToken(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\s+/g, " ");
}

/**
 * Compute whether a horizontal TV FlatList should smoothly scroll on focus,
 * including 1-card leading-edge lookahead so moving all the way to the far-left
 * (RTL high indices) or far-right never hits an unmounted virtualization wall.
 *
 * When landing vertically on an interior card (between minViewable and maxViewable),
 * returns shouldScroll=false so horizontal rows don't drift during vertical D-pad navigation.
 */
export function computeTvRailScrollPlan({
  index,
  prevIndex,
  viewableIndices,
  minViewable,
  maxViewable,
  defaultViewPosition = 0.35,
}) {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
    return { shouldScroll: false, viewPosition: defaultViewPosition };
  }

  const hasViewable =
    viewableIndices instanceof Set
      ? viewableIndices.size > 0
      : Array.isArray(viewableIndices) && viewableIndices.length > 0;

  if (!hasViewable) {
    // Before viewability callback settles, only scroll once moving beyond the first 3 cards
    if (index <= 2) {
      return { shouldScroll: false, viewPosition: defaultViewPosition };
    }
    return { shouldScroll: true, viewPosition: 0.65 };
  }

  const isMovingForward = typeof prevIndex === "number" && prevIndex >= 0 && index > prevIndex;
  const isMovingBackward = typeof prevIndex === "number" && prevIndex >= 0 && index < prevIndex;
  const isViewable =
    viewableIndices instanceof Set
      ? viewableIndices.has(index)
      : viewableIndices.includes(index);

  // Outside current fully viewable window -> always scroll into safe comfortable edge
  if (!isViewable) {
    if (index > maxViewable) {
      return { shouldScroll: true, viewPosition: 0.72 };
    }
    if (index < minViewable) {
      return { shouldScroll: true, viewPosition: 0.25 };
    }
    return { shouldScroll: true, viewPosition: defaultViewPosition };
  }

  // Proactive lookahead when stepping horizontally toward the leading edge (far-left in RTL):
  // focusing the last visible card scrolls it slightly inward so the NEXT card mounts & peeks on screen!
  if (isMovingForward && index >= maxViewable) {
    return { shouldScroll: true, viewPosition: 0.62 };
  }

  // Proactive lookahead when stepping back toward index 0:
  if (isMovingBackward && index <= minViewable && index > 0) {
    return { shouldScroll: true, viewPosition: 0.32 };
  }
  if (isMovingBackward && index === 0 && minViewable > 0) {
    return { shouldScroll: true, viewPosition: 0 };
  }

  // Safely inside the visible row interior -> stay rock-steady (no vertical-navigation drift)
  return { shouldScroll: false, viewPosition: defaultViewPosition };
}

/**
 * Canonical series key for client-side Latest Episodes deduplication
 * across subbed anime, dubbed anime, aw-dubbed, and sd2.
 */
export function getLatestEpisodeSeriesKey(item) {
  if (!item || typeof item !== "object") return "";
  const dubbedKind = normalizeToken(item.dubbedKind);
  if (dubbedKind === "dubbed-anime") {
    const slug = normalizeToken(item.dubbedSlug);
    if (slug) return `dubbed-anime:${slug}`;
  } else if (dubbedKind === "sd2") {
    const slug = normalizeToken(item.sd2Slug);
    if (slug) return `sd2:${slug}`;
    const sd2Id = Number(item.sd2Id);
    if (Number.isFinite(sd2Id) && sd2Id > 0) return `sd2:id:${sd2Id}`;
  } else if (dubbedKind === "aw-dubbed") {
    const aw = normalizeToken(item.awKey || item.awSeries);
    if (aw) return `aw-dubbed:${aw}`;
  }

  if (dubbedKind) {
    const name = normalizeToken(item.titleAr || item.name || item.english);
    return `${dubbedKind}:${name || normalizeToken(item.id)}`;
  }

  const animeId = Number(item.animeId || item.anilistId);
  if (Number.isFinite(animeId) && animeId > 0) return `sub:ani:${animeId}`;
  const anslayerId = Number(item.anslayerId);
  if (Number.isFinite(anslayerId) && anslayerId > 0) return `sub:as:${anslayerId}`;
  const awId = normalizeToken(item.awAnimeId);
  if (awId) return `sub:aw:${awId}`;
  const title = normalizeToken(item.romaji || item.english || item.name || item.titleAr);
  return title ? `sub:t:${title}` : "";
}

/**
 * Deduplicate latest episodes by series key so the same show poster never
 * repeats multiple times in the Latest Episodes rail (TV & phone).
 */
export function dedupeLatestEpisodeItems(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const bestBySeries = new Map();
  const orderBySeries = new Map();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object") continue;
    const key = getLatestEpisodeSeriesKey(item);
    if (!key) continue;

    if (!bestBySeries.has(key)) {
      bestBySeries.set(key, item);
      orderBySeries.set(key, i);
      continue;
    }

    const prev = bestBySeries.get(key);
    const curEp = Number(item.episode) || 0;
    const prevEp = Number(prev.episode) || 0;
    const curTs = item.updatedAt ? Date.parse(String(item.updatedAt)) || 0 : 0;
    const prevTs = prev.updatedAt ? Date.parse(String(prev.updatedAt)) || 0 : 0;

    if (
      curEp > prevEp ||
      (curEp === prevEp && curTs > prevTs) ||
      (curEp === prevEp && curTs === prevTs && Boolean(item.cover) && !prev.cover)
    ) {
      bestBySeries.set(key, {
        ...item,
        updatedAt: curTs >= prevTs ? item.updatedAt : prev.updatedAt,
      });
    }
  }

  return [...bestBySeries.entries()]
    .sort((a, b) => (orderBySeries.get(a[0]) ?? 0) - (orderBySeries.get(b[0]) ?? 0))
    .map(([, item]) => item);
}
