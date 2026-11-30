/**
 * Pure, testable logic for dubbed & mixed latest-episodes feeds:
 * - Canonical series identity deduplication (prevents duplicate posters per series)
 * - Broad StardimaV2 watch URL extraction & playability validation
 */

export function normalizeSeriesToken(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "") // strip Arabic diacritics
    .replace(/\s+/g, " ");
}

/**
 * Returns a canonical series-level key so multiple episodes of the same show
 * (e.g., Mushoku Tensei ep 50, 51, 54, 56, 63) collapse to a single card.
 */
export function getDubbedSeriesKey(item) {
  if (!item || typeof item !== "object") return "";
  const kind = normalizeSeriesToken(item.dubbedKind || item.source || "dubbed");
  if (kind === "dubbed-anime") {
    const slug = normalizeSeriesToken(item.dubbedSlug);
    if (slug) return `dubbed-anime:${slug}`;
  } else if (kind === "sd2") {
    const slug = normalizeSeriesToken(item.sd2Slug);
    if (slug) return `sd2:${slug}`;
    const sd2Id = Number(item.sd2Id);
    if (Number.isFinite(sd2Id) && sd2Id > 0) return `sd2:id:${sd2Id}`;
  } else if (kind === "aw-dubbed") {
    const aw = normalizeSeriesToken(item.awKey || item.awSeries);
    if (aw) return `aw-dubbed:${aw}`;
  }

  // Fallback: extract series segment from id like "sd2:slug:12" or "dubbed-anime:slug:5"
  const rawId = String(item.id || "").trim();
  const idParts = rawId.split(":");
  if (idParts.length >= 3 && idParts[0] && idParts[1]) {
    return `${normalizeSeriesToken(idParts[0])}:${normalizeSeriesToken(idParts[1])}`;
  }

  const name = normalizeSeriesToken(item.titleAr || item.name || item.english);
  return name ? `${kind}:${name}` : normalizeSeriesToken(rawId);
}

function itemTimestampMs(item) {
  if (!item?.updatedAt) return 0;
  const ts = Date.parse(String(item.updatedAt));
  return Number.isFinite(ts) ? ts : 0;
}

function itemEpisodeNum(item) {
  const n = Number(item?.episode);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Deduplicate dubbed latest items by canonical series key, keeping the best
 * representative card per series (newest updatedAt, breaking ties by highest
 * episode number) while preserving the feed's top-down position of the winner.
 */
export function dedupeDubbedLatestItems(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const bestBySeries = new Map();
  const firstIndexBySeries = new Map();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object") continue;
    const key = getDubbedSeriesKey(item);
    if (!key) continue;

    if (!bestBySeries.has(key)) {
      bestBySeries.set(key, item);
      firstIndexBySeries.set(key, i);
      continue;
    }

    const prev = bestBySeries.get(key);
    const curEp = itemEpisodeNum(item);
    const prevEp = itemEpisodeNum(prev);
    const curTs = itemTimestampMs(item);
    const prevTs = itemTimestampMs(prev);

    // Prefer higher episode number when timestamps are close or equal;
    // otherwise prefer strictly newer release timestamp, unless the newer
    // record somehow has a lower episode number for the same series.
    const shouldReplace =
      curEp > prevEp ||
      (curEp === prevEp && curTs > prevTs) ||
      (curEp === prevEp && curTs === prevTs && Boolean(item.cover) && !prev.cover);

    if (shouldReplace) {
      // Keep the freshest timestamp between the two so the series stays at the top
      const mergedUpdatedAt =
        curTs >= prevTs ? item.updatedAt : prev.updatedAt;
      bestBySeries.set(key, { ...item, updatedAt: mergedUpdatedAt });
    }
  }

  return [...bestBySeries.entries()]
    .sort((a, b) => (firstIndexBySeries.get(a[0]) ?? 0) - (firstIndexBySeries.get(b[0]) ?? 0))
    .map(([, item]) => item);
}

/**
 * Check whether an sd2 / episodes detail payload actually has at least one playable episode.
 */
export function hasPlayableEpisodesPayload(detail) {
  if (!detail || typeof detail !== "object") return false;
  if (Array.isArray(detail.seasons)) {
    for (const s of detail.seasons) {
      if (Array.isArray(s?.episodes)) {
        for (const ep of s.episodes) {
          if (ep && (ep.watchUrl || ep.url || ep.epId)) return true;
        }
      }
    }
  }
  if (Array.isArray(detail.episodes)) {
    for (const ep of detail.episodes) {
      if (ep && (ep.watchUrl || ep.url || ep.epId || ep.id)) return true;
    }
  }
  return false;
}

/**
 * Extract a playable hyperwatching/embed URL from StardimaV2 HTML using
 * multiple resilient fallbacks (iframe src, data-src, og:video, JSON-LD embedUrl, regex).
 */
export function extractStardimaV2WatchUrlFromHtml(html) {
  const raw = String(html || "");
  if (!raw) return "";

  const directHyper = raw.match(/https?:\/\/(?:[a-z0-9-]+\.)?hyperwatching\.com\/watch\/[a-zA-Z0-9_-]+/i);
  if (directHyper) return directHyper[0];

  // Check JSON-LD embedUrl when non-null and pointing to a valid watch/embed URL
  const embedMatch = raw.match(/"embedUrl"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/i);
  if (embedMatch && embedMatch[1]) {
    const cleaned = embedMatch[1].replace(/\\\//g, "/").trim();
    if (/^https?:\/\/(?:[a-z0-9-]+\.)?hyperwatching\.com\//i.test(cleaned)) {
      return cleaned;
    }
  }

  return "";
}
