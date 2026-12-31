/**
 * Pure grouping logic for downloaded anime works in "تنزيلاتي".
 * Unifies episodes that belong to the same anime even when:
 * - some episodes were saved with an English title and others with Arabic title
 * - an episode was recovered from disk with animeId=0 and cover=""
 */

export function normalizeDownloadTitleKey(raw) {
  return String(raw || "")
    .trim()
    .toLocaleLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ");
}

export function buildDownloadGroups(downloads) {
  const list = Array.isArray(downloads) ? downloads : [];
  const byAnimeId = new Map();
  const orphans = [];

  for (const item of list) {
    if (!item) continue;
    const aid = Number(item.animeId) || 0;
    if (aid > 0) {
      const key = `anime:${aid}`;
      const bucket = byAnimeId.get(key) ?? [];
      bucket.push(item);
      byAnimeId.set(key, bucket);
    } else {
      orphans.push(item);
    }
  }

  // Index normalized titles -> canonical animeId group key so recovered
  // animeId=0 files merge directly into their real anime card (with cover).
  const titleToAnimeKey = new Map();
  for (const [key, entries] of byAnimeId.entries()) {
    for (const item of entries) {
      const norm = normalizeDownloadTitleKey(item.title);
      if (norm && !titleToAnimeKey.has(norm)) {
        titleToAnimeKey.set(norm, key);
      }
    }
  }

  const orphanBuckets = new Map();
  for (const item of orphans) {
    const norm = normalizeDownloadTitleKey(item.title);
    const matchedKey = norm ? titleToAnimeKey.get(norm) : null;
    if (matchedKey) {
      byAnimeId.get(matchedKey).push(item);
    } else {
      const key = `title:${norm || "unknown"}`;
      const bucket = orphanBuckets.get(key) ?? [];
      bucket.push(item);
      orphanBuckets.set(key, bucket);
    }
  }

  const allBuckets = [...byAnimeId.entries(), ...orphanBuckets.entries()];
  return allBuckets
    .map(([key, entries]) => {
      const items = [...entries].sort((a, b) => (a.ep || 0) - (b.ep || 0));
      const primaryItem = items.find((i) => Number(i.animeId) > 0 && i.cover)
        || items.find((i) => Number(i.animeId) > 0)
        || items[0];

      // Pick the most frequent title among non-orphan entries (ties broken by latest downloaded)
      const titleCounts = new Map();
      for (const it of items) {
        const t = String(it.title || "").trim();
        if (!t) continue;
        const prev = titleCounts.get(t) || { count: 0, latest: 0, hasId: 0 };
        titleCounts.set(t, {
          count: prev.count + 1,
          latest: Math.max(prev.latest, Number(it.downloadedAt) || 0),
          hasId: prev.hasId || (Number(it.animeId) > 0 ? 1 : 0),
        });
      }
      let bestTitle = primaryItem?.title || "أنمي";
      let bestScore = null;
      for (const [t, meta] of titleCounts.entries()) {
        if (
          !bestScore ||
          meta.hasId > bestScore.hasId ||
          (meta.hasId === bestScore.hasId && meta.count > bestScore.count) ||
          (meta.hasId === bestScore.hasId && meta.count === bestScore.count && meta.latest > bestScore.latest)
        ) {
          bestTitle = t;
          bestScore = meta;
        }
      }

      const legacyKeys = Array.from(
        new Set(
          items.map((it) => `${Number(it.animeId) || 0}:${String(it.title || "").trim().toLocaleLowerCase()}`),
        ),
      );

      return {
        key,
        legacyKeys,
        animeId: Number(primaryItem?.animeId) || 0,
        title: bestTitle,
        cover: items.find((i) => !!i.cover)?.cover ?? "",
        items,
        totalSize: items.reduce((sum, it) => sum + (Number(it.fileSize) || 0), 0),
        lastDownloadedAt: items.reduce((latest, it) => Math.max(latest, Number(it.downloadedAt) || 0), 0),
      };
    })
    .sort((a, b) => b.lastDownloadedAt - a.lastDownloadedAt);
}

/**
 * Find a known DownloadItem whose normalized title matches a disk-recovered
 * folder title so reconcileDiskDownloads inherits real animeId and cover.
 */
export function matchRecoveredTitleToExisting(existingDownloads, cleanTitle) {
  const norm = normalizeDownloadTitleKey(cleanTitle);
  if (!norm || !Array.isArray(existingDownloads)) return null;
  return (
    existingDownloads.find(
      (item) => item && Number(item.animeId) > 0 && normalizeDownloadTitleKey(item.title) === norm,
    ) || null
  );
}
