/**
 * Pure client rules for the 2026-12-25 audit fixes. Kept dependency-free so
 * node:test can cover the exact decisions the screens make.
 */

/** Empty or degraded unified-search answers must never poison the cache. */
export function shouldCacheUnifiedSearch({ ok, degraded, items } = {}) {
  return Boolean(ok) && !degraded && Array.isArray(items) && items.length > 0;
}

export function isDegradedUnifiedSearch({ ok, degraded } = {}) {
  return !ok || Boolean(degraded);
}

function normalizeCatalogTitle(item) {
  const raw =
    item?.title?.english ||
    item?.title?.romaji ||
    item?.englishTitle ||
    item?.enTitle ||
    (typeof item?.title === "string" ? item.title : "") ||
    "";
  return String(raw).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

/**
 * Merge manga + manhwa catalog search results (primary tab first) so a
 * manhwa such as Solo Leveling is still findable from the manga tab.
 * The same work offered by both sources is shown once.
 */
export function mergeMangaCatalogSearch(primary = [], secondary = []) {
  const seenIds = new Set();
  const seenTitles = new Set();
  const merged = [];
  for (const item of [...(primary || []), ...(secondary || [])]) {
    if (!item) continue;
    const idKey = `${item.source || ""}:${String(item.id ?? "")}`;
    const titleKey = normalizeCatalogTitle(item);
    if (seenIds.has(idKey)) continue;
    if (titleKey && seenTitles.has(titleKey)) continue;
    seenIds.add(idKey);
    if (titleKey) seenTitles.add(titleKey);
    merged.push(item);
  }
  return merged;
}

function chapterNumber(chapter) {
  const raw = chapter?.numberStr ?? chapter?.number;
  const value = parseFloat(String(raw ?? ""));
  return Number.isFinite(value) ? value : null;
}

/**
 * Resolve a requested chapter jump against the actual chapter list.
 * Requesting chapter 16 when the list ends at 15 is "unavailable" —
 * never silently open chapter 15 as if it were 16.
 */
export function resolveJumpChapter(chapters = [], rawJump = "", rawSlug = "") {
  const sorted = [...(chapters || [])]
    .filter(Boolean)
    .sort((a, b) => (chapterNumber(a) ?? 0) - (chapterNumber(b) ?? 0));
  const latest = sorted.length ? chapterNumber(sorted[sorted.length - 1]) : null;
  const slug = String(rawSlug || "").trim();
  if (slug) {
    const bySlug = sorted.find((c) => String(c.slug || "").trim() === slug);
    if (bySlug) return { target: bySlug, unavailable: false, requested: chapterNumber(bySlug), latest };
    if (!String(rawJump || "").trim()) {
      return { target: null, unavailable: true, requested: null, latest };
    }
  }
  const requested = parseFloat(String(rawJump || "").trim());
  if (!Number.isFinite(requested) || requested <= 0 || sorted.length === 0) {
    return { target: null, unavailable: sorted.length > 0, requested: Number.isFinite(requested) ? requested : null, latest };
  }
  if (latest !== null && requested > latest) {
    return { target: null, unavailable: true, requested, latest };
  }
  const target =
    sorted.find((c) => chapterNumber(c) === requested) ||
    sorted.find((c) => Math.floor(chapterNumber(c) ?? -1) === Math.floor(requested)) ||
    sorted.find((c) => (chapterNumber(c) ?? 0) >= requested) ||
    null;
  return { target, unavailable: !target, requested, latest };
}

function inferResolution(url, declared) {
  const value = Number(declared || 0);
  if (Number.isFinite(value) && value > 0) return value;
  const match = String(url || "").match(/(?:^|[-_/])(144|240|360|480|540|720|1080|1440|2160)p?(?:[-_.?/]|$)/i);
  return match ? Number(match[1]) : null;
}

/**
 * OST video is capped at 720p on every surface (phone and TV). A variant
 * whose resolution is unknown or above 720 is not offered; the OP/ED item
 * itself stays listed and its audio remains playable.
 */
export function selectOstVideo(item, { tvMode = false } = {}) {
  if (!item) return null;
  const variants = [
    { url: item.videoUrl, resolution: inferResolution(item.videoUrl, item.resolution) },
    { url: item.videoUrlHd, resolution: inferResolution(item.videoUrlHd, item.resolutionHd) },
  ].filter((v) => v.url && v.resolution !== null && v.resolution <= 720);
  if (!variants.length) return null;
  const sorted = [...variants].sort((a, b) =>
    tvMode ? b.resolution - a.resolution : a.resolution - b.resolution,
  );
  return sorted[0];
}

/** OP/ED badge always carries its number (sequence 0 means the first). */
export function ostBadgeLabel(item) {
  const type = String(item?.type || "OP").toUpperCase() === "ED" ? "ED" : "OP";
  const sequence = Number(item?.sequence || 0);
  return `${type}${Number.isFinite(sequence) && sequence > 0 ? sequence : 1}`;
}

const SETTINGS_CLEAR_PATTERNS = [
  /cache/i,
  /^nova:anime-(detail|episodes):/i,
  /^desc-ar-/i,
  /^ep-comment-counts-/i,
  /^adult-warn-/i,
  /^searchHistory$/i,
  /^nova-theme$/i,
  /^pref-/i,
  /^sub-(settings|offset)-/i,
  /^tv-(mode|focus|subtitle)/i,
  /^animation-notice-dismissed$/i,
];

/**
 * "Clear cache & settings" removes only cache/preference keys. Login,
 * favorites, history, lists, ratings, progress and download records are
 * user data with their own controls and must survive this button.
 */
export function isClearableSettingsKey(key) {
  const value = String(key || "");
  if (!value) return false;
  return SETTINGS_CLEAR_PATTERNS.some((pattern) => pattern.test(value));
}

export function formatStorageKb(kb) {
  const value = Number(kb || 0);
  if (!Number.isFinite(value) || value <= 0) return "0KB";
  if (value < 1024) return `${Math.round(value)}KB`;
  return `${(value / 1024).toFixed(1)}MB`;
}
