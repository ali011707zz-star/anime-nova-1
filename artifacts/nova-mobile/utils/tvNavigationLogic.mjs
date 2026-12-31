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

  // Outside current fully viewable window -> gently bring into view (~1 card step, never jarring jump)
  if (!isViewable) {
    if (index > maxViewable) {
      return { shouldScroll: true, viewPosition: 0.82 };
    }
    if (index < minViewable) {
      return { shouldScroll: true, viewPosition: 0.18 };
    }
    return { shouldScroll: true, viewPosition: defaultViewPosition };
  }

  // Proactive gentle lookahead when stepping horizontally toward the leading edge (far-left in RTL):
  // keeps the focused card comfortably inside the leading third while peeking the next card (~1 card advance).
  if (index >= maxViewable && index > 0 && (isMovingForward || prevIndex === -1 || prevIndex === undefined)) {
    return { shouldScroll: true, viewPosition: 0.78 };
  }

  // Proactive gentle lookahead when stepping back toward index 0:
  if (index <= minViewable && index > 0 && (isMovingBackward || prevIndex === -1 || prevIndex === undefined)) {
    return { shouldScroll: true, viewPosition: 0.22 };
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
 * Explicit D-pad targets for a poster grid. Poster grids are vertical
 * FlatLists, so the native horizontal-row handler (HorizontalScrollView
 * only) never sees left/right and generic FocusFinder can drop a row.
 * RTL: index 0 is rightmost, indices grow leftwards; Right=index-1,
 * Left=index+1 in-row. Horizontal edges stay; Up from first row is null
 * (return to header/tabs); Down clamps into a short final row.
 */
/**
 * Scroll plan for a multi-column poster grid. FlatList scrollToIndex takes
 * a ROW index when numColumns > 1 (VirtualizedList data is rows), while
 * focus/viewability indices are item indices. Feeding an item index to
 * scrollToIndex therefore jumps one row per card on every left/right
 * press. Horizontal moves inside a row must never scroll vertically;
 * only a row change to a clipped/off-screen row scrolls, by row.
 */
export function computeTvGridScrollPlan({ index, prevIndex, columns, viewableIndices } = {}) {
  const cols = Math.floor(Number(columns));
  const i = Math.floor(Number(index));
  if (!Number.isFinite(cols) || !Number.isFinite(i) || cols <= 0 || i < 0) {
    return { shouldScroll: false, row: 0, viewPosition: 0.35 };
  }
  const row = Math.floor(i / cols);
  const prev = typeof prevIndex === "number" && prevIndex >= 0 ? Math.floor(prevIndex) : -1;
  if (prev >= 0 && Math.floor(prev / cols) === row) {
    return { shouldScroll: false, row, viewPosition: 0.35 };
  }
  const viewable = viewableIndices instanceof Set ? viewableIndices : new Set(Array.isArray(viewableIndices) ? viewableIndices : []);
  if (viewable.size === 0) {
    return row > 1
      ? { shouldScroll: true, row, viewPosition: 0.35 }
      : { shouldScroll: false, row, viewPosition: 0.35 };
  }
  const rows = [...viewable].map((v) => Math.floor(v / cols));
  const minRow = Math.min(...rows);
  const maxRow = Math.max(...rows);
  const rowStart = row * cols;
  const rowFullyViewable = Array.from({ length: cols }, (_, k) => rowStart + k).every((v) => viewable.has(v));
  if (row > maxRow) return { shouldScroll: true, row, viewPosition: 0.04 };
  if (row < minRow) return { shouldScroll: true, row, viewPosition: 0.04 };
  if (!rowFullyViewable && row === maxRow && prev >= 0 && Math.floor(prev / cols) < row) {
    return { shouldScroll: true, row, viewPosition: 0.04 };
  }
  if (!rowFullyViewable && row === minRow && prev >= 0 && Math.floor(prev / cols) > row) {
    return { shouldScroll: true, row, viewPosition: 0.04 };
  }
  return { shouldScroll: false, row, viewPosition: 0.35 };
}

export function computeTvGridFocusTargets({ index, count, columns, rtl = true } = {}) {
  const total = Math.floor(Number(count));
  const cols = Math.floor(Number(columns));
  const i = Math.floor(Number(index));
  if (!Number.isFinite(total) || !Number.isFinite(cols) || !Number.isFinite(i) || total <= 0 || cols <= 0 || i < 0 || i >= total) {
    return { right: null, left: null, up: null, down: null };
  }
  const column = i % cols;
  const rowStart = i - column;
  const rowEnd = Math.min(rowStart + cols - 1, total - 1);
  const visuallyRight = column > 0 ? i - 1 : i;
  const visuallyLeft = i < rowEnd ? i + 1 : i;
  const up = i - cols >= 0 ? i - cols : null;
  let down;
  if (i + cols < total) down = i + cols;
  else if (rowStart + cols < total) down = total - 1;
  else down = i;
  return rtl
    ? { right: visuallyRight, left: visuallyLeft, up, down }
    : { right: visuallyLeft, left: visuallyRight, up, down };
}

/**
 * Returns the React Native flexDirection for FlatList columnWrapperStyle so
 * cards ALWAYS lay out visually Right-to-Left (matching useTvGridFocus rtl=true)
 * regardless of whether the Android TV OS locale is Arabic (isRTL=true) or
 * English (isRTL=false).
 */
export function resolveGridColumnDirection(isSystemRtl) {
  return isSystemRtl ? "row" : "row-reverse";
}

/**
 * Explicit horizontal D-pad targets for a single-row rail (RTL or LTR).
 * Edges stay clamped on self so pressing Left/Right at the start/end of a rail
 * never jumps randomly to another row or off-screen container.
 */
export function computeTvHorizontalRailFocusTargets({ index, count, rtl = true } = {}) {
  const total = Math.floor(Number(count));
  const i = Math.floor(Number(index));
  if (!Number.isFinite(total) || !Number.isFinite(i) || total <= 0 || i < 0 || i >= total) {
    return { right: null, left: null };
  }
  const visuallyRight = i > 0 ? i - 1 : i;
  const visuallyLeft = i < total - 1 ? i + 1 : i;
  return rtl
    ? { right: visuallyRight, left: visuallyLeft }
    : { right: visuallyLeft, left: visuallyRight };
}

/**
 * Compute Android ReactViewManager nextFocus* native prop values for a grid cell.
 * Uses -1 (View.NO_ID) when a vertical neighbor is absent/unmounted so native
 * vertical focus search / header return works seamlessly, while horizontal
 * targets ALWAYS lock to the same-row neighbor or self at row edges.
 */
export function computeTvGridNativeNextFocus({ index, count, columns, handles, rtl = true } = {}) {
  const map = handles && typeof handles === "object" ? handles : {};
  const self = typeof map[index] === "number" && map[index] > 0 ? map[index] : -1;
  const targets = computeTvGridFocusTargets({ index, count, columns, rtl });
  const resolve = (target) => {
    if (target === null || target === undefined) return -1;
    const h = map[target];
    return typeof h === "number" && h > 0 ? h : -1;
  };
  const rightHandle = resolve(targets.right);
  const leftHandle = resolve(targets.left);
  return {
    nextFocusRight: rightHandle > 0 ? rightHandle : self,
    nextFocusLeft: leftHandle > 0 ? leftHandle : self,
    nextFocusUp: resolve(targets.up),
    nextFocusDown: resolve(targets.down),
  };
}

/**
 * Compute Android ReactViewManager nextFocusRight/nextFocusLeft native prop
 * values for a single-row horizontal TV rail (or header button bar).
 */
export function computeTvRailNativeNextFocus({ index, count, handles, rtl = true } = {}) {
  const map = handles && typeof handles === "object" ? handles : {};
  const self = typeof map[index] === "number" && map[index] > 0 ? map[index] : -1;
  const targets = computeTvHorizontalRailFocusTargets({ index, count, rtl });
  const resolve = (target) => {
    if (target === null || target === undefined) return -1;
    const h = map[target];
    return typeof h === "number" && h > 0 ? h : -1;
  };
  const rightHandle = resolve(targets.right);
  const leftHandle = resolve(targets.left);
  return {
    nextFocusRight: rightHandle > 0 ? rightHandle : self,
    nextFocusLeft: leftHandle > 0 ? leftHandle : self,
  };
}

/**
 * Decide whether JS FlatList focus-scrolling should be skipped because the
 * native Android TV engine (MainActivity.kt) already scrolls smoothly on D-pad.
 * Skipping eliminates 3-way scroll fighting and cursor lag on TV boxes.
 */
export function shouldSkipJsTvListScroll({
  platformOs = "android",
  nativeKeyBridge = false,
  nativeRingActive = false,
} = {}) {
  return platformOs === "android" && Boolean(nativeKeyBridge || nativeRingActive);
}

/**
 * Reconcile native Android novaTvFocusChanged events with JS TvPressable state.
 * - If nextTag is a valid view tag, immediately activate that registered tag
 *   (so cursor visibility never lags behind native focus moves) and clear any
 *   different previously active tag.
 * - If nextTag is null/invalid (-1), respect a short grace window after a fresh
 *   JS onFocus so transient native clear events never blink/wipe the focus ring.
 */
export function resolveTvNativeFocusSync({
  nextTag = null,
  activeTag = null,
  lastJsFocusAt = 0,
  now = Date.now(),
  graceMs = 150,
} = {}) {
  const validNext = typeof nextTag === "number" && nextTag > 0 ? nextTag : null;
  const validActive = typeof activeTag === "number" && activeTag > 0 ? activeTag : null;
  if (validNext !== null) {
    return {
      shouldClearActive: validActive !== null && validActive !== validNext,
      activateTag: validNext,
    };
  }
  const withinGrace = Number.isFinite(lastJsFocusAt) && lastJsFocusAt > 0 && now - lastJsFocusAt < graceMs;
  return {
    shouldClearActive: !withinGrace && validActive !== null,
    activateTag: null,
  };
}

/**
 * Chunk a flat list of grid items into fixed-size visual rows for TV row-locked
 * HorizontalScrollView rendering (ensuring MainActivity.kt handles Left/Right
 * strictly within each row and Up/Down strictly across rows).
 */
export function chunkItemsIntoRows(items, columns) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const cols = Math.max(1, Math.floor(Number(columns) || 1));
  const rows = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(items.slice(i, i + cols));
  }
  return rows;
}

/**
 * Guard against stale asynchronous React Native Pressable.onFocus events
 * arriving after Android native focus has already moved to a different view.
 * Prevents split/double focus rings during rapid D-pad navigation.
 */
export function shouldAcceptJsTvFocusEvent({
  viewTag = null,
  lastNativeFocusTag = null,
  nativeRingActive = false,
} = {}) {
  const v = typeof viewTag === "number" && viewTag > 0 ? viewTag : null;
  const n = typeof lastNativeFocusTag === "number" && lastNativeFocusTag > 0 ? lastNativeFocusTag : null;
  if (nativeRingActive && n !== null && v !== null && v !== n) {
    return false;
  }
  return true;
}

/**
 * Decide whether a freshly downloaded OTA update can reload the app immediately
 * without disrupting active video playback or manga reading.
 */
export const OTA_RESUME_RELOAD_MIN_BG_MS = 5 * 60 * 1000;

export function shouldAutoReloadOta({
  isUpdateFetched = false,
  pathname = "/",
  trigger = "resume",
  backgroundDurationMs = OTA_RESUME_RELOAD_MIN_BG_MS,
} = {}) {
  if (!isUpdateFetched) return false;
  // Never interrupt the user right after opening the app; expo-updates will
  // seamlessly apply the downloaded bundle on the next cold start.
  if (trigger === "startup" || trigger === "exit-media") return false;
  if (trigger === "resume" && Number(backgroundDurationMs || 0) < OTA_RESUME_RELOAD_MIN_BG_MS) {
    return false;
  }
  const p = String(pathname || "").toLowerCase();
  if (
    p.includes("/watch") ||
    p.includes("/player") ||
    p.includes("/cinema") ||
    p.includes("/reader") ||
    p.includes("/party")
  ) {
    return false;
  }
  return true;
}
