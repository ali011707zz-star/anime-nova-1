/**
 * Pure timing, throttling, and instant-cache helpers for silky-smooth,
 * zero-jank server list appearance across all ANIME NOVA watch screens.
 */

export function computeServerStaggerDelay(index, options = {}) {
  const safeIndex = Math.max(0, Math.floor(Number(index) || 0));
  const stepMs = Number.isFinite(options.stepMs) ? Math.max(0, options.stepMs) : 28;
  const maxStaggerItems = Number.isFinite(options.maxStaggerItems)
    ? Math.max(0, options.maxStaggerItems)
    : 5;
  return Math.min(safeIndex, maxStaggerItems) * stepMs;
}

export function shouldAnimateServerLayout(
  prevCount,
  nextCount,
  lastAnimTs,
  nowTs,
  minGapMs = 240,
) {
  if (nextCount <= 0) return false;
  if (prevCount === nextCount) return false;
  if (lastAnimTs > 0 && nowTs - lastAnimTs < minGapMs) return false;
  return true;
}

/**
 * Lightweight bounded in-memory TTL cache for server lists so revisiting an
 * episode or bouncing back from the player renders servers in 0ms.
 */
export function createTimedServerCache(ttlMs = 120_000, maxEntries = 24) {
  const store = new Map();

  function prune(now) {
    for (const [k, entry] of store) {
      if (now >= entry.expiresAt) store.delete(k);
    }
    while (store.size > maxEntries) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }

  return {
    get(key, now = Date.now()) {
      const entry = store.get(key);
      if (!entry) return null;
      if (now >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      store.delete(key);
      store.set(key, entry);
      return entry.value;
    },
    set(key, value, now = Date.now()) {
      store.delete(key);
      store.set(key, { value, expiresAt: now + ttlMs });
      prune(now);
    },
    clear() {
      store.clear();
    },
    size() {
      return store.size;
    },
  };
}
