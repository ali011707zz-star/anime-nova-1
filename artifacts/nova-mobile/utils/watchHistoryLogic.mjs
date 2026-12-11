/** Pure helpers for continue-watching/history consistency. */

export function historyEpisodeKey(item) {
  const kind = item?.contentKind || "anime";
  const key = item?.contentKey || String(item?.animeId || "");
  return `${kind}:${key}:${item?.ep || 0}:${item?.season || 1}`;
}

export function historyWorkKey(item) {
  const kind = item?.contentKind || "anime";
  const key = item?.contentKey || String(item?.animeId || "");
  return `${kind}:${key}:${item?.season || 1}`;
}

function updatedAt(item) {
  const value = Number(item?.updatedAt);
  return Number.isFinite(value) ? value : 0;
}

export function latestHistoryByWork(items, limit = 100) {
  const byWork = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item) continue;
    const key = historyWorkKey(item);
    const existing = byWork.get(key);
    if (!existing || updatedAt(item) >= updatedAt(existing)) byWork.set(key, item);
  }
  return [...byWork.values()]
    .sort((a, b) => updatedAt(b) - updatedAt(a))
    .slice(0, Math.max(0, limit));
}

export function mergeHistorySnapshots(syncedItems, currentItems, pendingKeys = new Set()) {
  const byEpisode = new Map();
  for (const item of Array.isArray(syncedItems) ? syncedItems : []) {
    if (item) byEpisode.set(historyEpisodeKey(item), item);
  }
  for (const item of Array.isArray(currentItems) ? currentItems : []) {
    if (!item) continue;
    const key = historyEpisodeKey(item);
    const existing = byEpisode.get(key);
    if (!existing || pendingKeys.has(key) || updatedAt(item) >= updatedAt(existing)) {
      byEpisode.set(key, item);
    }
  }
  return [...byEpisode.values()]
    .sort((a, b) => updatedAt(b) - updatedAt(a))
    .slice(0, 100);
}

export function prependHistoryItem(items, item, limit = 100) {
  const key = historyEpisodeKey(item);
  return [item, ...(Array.isArray(items) ? items : []).filter((entry) => historyEpisodeKey(entry) !== key)]
    .slice(0, Math.max(0, limit));
}
