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

export function parseWatchedSeasonNumber(seasonLabel) {
  const match = String(seasonLabel ?? "").match(/(\d+)/);
  const parsed = match ? Number(match[1]) : 1;
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 1;
}

export function appendUniqueWatchedValue(existing, value) {
  const list = Array.isArray(existing) ? [...existing] : [];
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return { list, changed: false };
    const exists = list.some((item) => Number(item) === value);
    if (exists) return { list, changed: false };
    list.push(value);
    return { list, changed: true };
  }
  const str = String(value ?? "").trim();
  if (!str) return { list, changed: false };
  const exists = list.some((item) => String(item) === str);
  if (exists) return { list, changed: false };
  list.push(str);
  return { list, changed: true };
}
export function filterDeletedHistory(items, deletedIds, clearPending = false) {
  if (clearPending) return [];
  const deletedSet = deletedIds instanceof Set
    ? new Set([...deletedIds].map(Number).filter(Number.isFinite))
    : new Set((Array.isArray(deletedIds) ? deletedIds : []).map(Number).filter(Number.isFinite));
  if (deletedSet.size === 0) return Array.isArray(items) ? [...items] : [];
  return (Array.isArray(items) ? items : []).filter((item) => item && !deletedSet.has(Number(item.animeId)));
}
