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
  if (index >= maxViewable && index > 0 && (isMovingForward || prevIndex === -1 || prevIndex === undefined)) {
    return { shouldScroll: true, viewPosition: 0.62 };
  }

  // Proactive lookahead when stepping back toward index 0:
  if (index <= minViewable && index > 0 && (isMovingBackward || prevIndex === -1 || prevIndex === undefined)) {
    return { shouldScroll: true, viewPosition: 0.32 };
  }
  if (index === 0 && minViewable > 0) {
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

/**
 * Compute glowing golden TV focus ring metrics (border, glow, subtle scale, shadow).
 */
export function computeTvFocusRingMetrics({ width = 120, height = 44, isWhite = false } = {}) {
  const safeH = Number.isFinite(Number(height)) && Number(height) > 0 ? Number(height) : 44;
  const isCompact = safeH <= 64;
  return {
    borderColor: isWhite ? "#EA580C" : "#FACC15",
    glowColor: isWhite ? "rgba(234, 88, 12, 0.34)" : "rgba(250, 204, 21, 0.42)",
    haloColor: isWhite ? "rgba(234, 88, 12, 0.16)" : "rgba(250, 204, 21, 0.18)",
    borderWidth: isCompact ? 2.5 : 3,
    scale: isCompact ? 1.035 : 1.02,
    elevation: 9,
    shadowRadius: isCompact ? 10 : 14,
  };
}

/**
 * Decide whether the JS golden focus ring should render on a TvPressable.
 * Renders whenever native ring is absent OR failed to attach to the current focused node
 * (e.g., inside secondary Modal windows on Android TV 7-9).
 */
export function shouldRenderJsTvFocusRing({
  tvMode = false,
  nativeRing = false,
  focused = false,
  nativeRingAppliedForView = true,
} = {}) {
  if (!tvMode || !focused) return false;
  if (!nativeRing) return true;
  return nativeRingAppliedForView === false;
}

/**
 * Decide how to handle the very first D-pad key event when focus may not yet be placed.
 */
export function resolveTvFirstKeyAction({
  hasFocusedTarget = false,
  isDirectionalKey = false,
  isConfirmKey = false,
} = {}) {
  if (hasFocusedTarget) return "dispatch_normal";
  if (isDirectionalKey || isConfirmKey) return "recover_and_consume";
  return "ignore";
}

/**
 * Pick the highest-priority focusable candidate on a screen or modal.
 */
export function selectBestTvFocusTarget(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const eligible = candidates.filter((c) => c && c.focusable !== false && c.disabled !== true && c.visible !== false);
  if (!eligible.length) return null;
  const score = (c) => {
    let s = 0;
    if (c.inActiveModal) s += 1000;
    if (c.preferred) s += 500;
    if (c.primaryAction) s += 200;
    if (c.headerAction) s += 50;
    return s;
  };
  return eligible.reduce((best, cur) => (score(cur) > score(best) ? cur : best), eligible[0]);
}

/**
 * Simulate one vertical D-pad step the way the native TV focus engine does
 * inside a ScrollView: nearest row strictly below/above (row tolerance
 * 32dp), then closest column to the current centre. Candidates are
 * { id, top, bottom, centerX, focusable }. Returns the next id or null when
 * there is no target in that direction (focus stays, e.g. at page bottom
 * before the tab bar). Used to regression-test whole focus paths
 * (hero -> sections -> last row -> back up) without a physical TV.
 */
export function computeTvVerticalFocusStep(candidates, currentId, direction) {
  if (!Array.isArray(candidates) || (direction !== "down" && direction !== "up")) return null;
  const cur = candidates.find((c) => c && c.id === currentId);
  if (!cur) return null;
  const rowTol = 32;
  const tol = 14;
  const valid = [];
  let minVDist = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    if (!cand || cand.id === currentId || cand.focusable === false) continue;
    const vDist = direction === "down"
      ? (cand.top >= cur.bottom - tol ? Math.max(0, cand.top - cur.bottom) : null)
      : (cand.bottom <= cur.top + tol ? Math.max(0, cur.top - cand.bottom) : null);
    if (vDist === null) continue;
    valid.push({ cand, vDist });
    if (vDist < minVDist) minVDist = vDist;
  }
  if (!valid.length) return null;
  let best = null;
  let bestH = Number.POSITIVE_INFINITY;
  for (const { cand, vDist } of valid) {
    if (vDist > minVDist + rowTol) continue;
    const h = Math.abs((cand.centerX ?? 0) - (cur.centerX ?? 0));
    if (h < bestH) { bestH = h; best = cand; }
  }
  return best ? best.id : null;
}

/** Walk a full vertical focus path; stops when a step has no target. */
export function simulateTvVerticalFocusPath(candidates, startId, direction, maxSteps = 50) {
  const path = [startId];
  let current = startId;
  for (let i = 0; i < maxSteps; i++) {
    const next = computeTvVerticalFocusStep(candidates, current, direction);
    if (!next || path.includes(next)) break;
    path.push(next);
    current = next;
  }
  return path;
}
