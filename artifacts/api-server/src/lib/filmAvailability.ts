/**
 * filmAvailability.ts — Nova Film availability map.
 *
 * Hides only titles/episodes confirmed empty by two separated full scans
 * (client reports after phone extraction + server descriptors settle).
 * Unknown titles always show. Positive knowledge comes from client scans,
 * server source streams, the verified EgyWatch index and the live vault.
 * Persisted in app_config so a git reset / restart cannot wipe it.
 * Kill switch: FILM_HIDE_CONFIRMED_EMPTY=0 restores the full catalog.
 */
import { sbSelect, sbUpsert } from "./supabaseClient.js";
import {
  availabilityKey,
  entryState,
  isHidden,
  recordEmpty,
  recordPositive,
  type AvailabilityEntry,
} from "./filmAvailabilityLogic.mjs";

const CONFIG_KEY = "film_availability_v1";
const MAX_ENTRIES = 20000;
const HIDE_ENABLED = process.env.FILM_HIDE_CONFIRMED_EMPTY !== "0";

const map = new Map<string, AvailabilityEntry>();
const counters = new Map<string, { shown: number; hidden: number; lastAt: number }>();
let loaded = false;
let loading: Promise<void> | null = null;
let persistTimer: NodeJS.Timeout | null = null;
let dirty = false;

async function load(): Promise<void> {
  if (loaded) return;
  if (!loading) {
    loading = (async () => {
      try {
        const rows = await sbSelect("app_config", { key: `eq.${CONFIG_KEY}` }, { limit: 1 });
        const raw = rows?.[0]?.value;
        if (raw) {
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          for (const [k, v] of Object.entries(parsed?.entries || {})) {
            if (v && typeof v === "object") map.set(k, v as AvailabilityEntry);
          }
          for (const [k, v] of Object.entries(parsed?.counters || {})) {
            if (v && typeof v === "object") counters.set(k, v as any);
          }
        }
      } catch {}
      loaded = true;
    })();
  }
  await loading;
}
void load();

function schedulePersist(): void {
  dirty = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!dirty) return;
    dirty = false;
    // Prune oldest unknown/expired entries beyond the cap.
    if (map.size > MAX_ENTRIES) {
      const now = Date.now();
      const sorted = [...map.entries()].sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
      for (const [k, v] of sorted) {
        if (map.size <= MAX_ENTRIES) break;
        if (entryState(v, now) === "unknown") map.delete(k);
      }
    }
    const payload = JSON.stringify({
      entries: Object.fromEntries(map),
      counters: Object.fromEntries(counters),
    });
    sbUpsert("app_config", { key: CONFIG_KEY, value: payload, updated_at: new Date().toISOString() }, "key").catch(() => {});
  }, 15_000);
  persistTimer.unref?.();
}

export function availabilityHideEnabled(): boolean {
  return HIDE_ENABLED;
}

/** Record a scan outcome. Empty only counts from full client scans. */
export function recordAvailability(opts: {
  type: string;
  id: number;
  season?: number;
  episode?: number;
  hasServers: boolean;
  count?: number;
  source: string;
}): void {
  const id = Number(opts.id) || 0;
  if (!id) return;
  const now = Date.now();
  const workKey = availabilityKey(opts.type, id);
  const epKey = availabilityKey(opts.type, id, opts.season ?? 1, opts.episode ?? 1);
  if (opts.hasServers) {
    map.set(epKey, recordPositive(map.get(epKey) || null, now, opts.source, opts.count));
    map.set(workKey, recordPositive(map.get(workKey) || null, now, opts.source, opts.count));
    schedulePersist();
    return;
  }
  // Empty: episode-level always; work-level only from S1E1 (or a movie),
  // so one missing later episode never hides a playable series.
  const epNext = recordEmpty(map.get(epKey) || null, now, opts.source);
  if (epNext) map.set(epKey, epNext);
  if ((opts.season ?? 1) === 1 && (opts.episode ?? 1) === 1) {
    const workNext = recordEmpty(map.get(workKey) || null, now, opts.source);
    if (workNext) map.set(workKey, workNext);
  }
  schedulePersist();
}

/** Seed positive knowledge from verified index / live vault rows at serve time. */
export function seedConfirmed(items: Array<{ id?: any; tmdbType?: string; mediaType?: string }>, source: string): void {
  const now = Date.now();
  let changed = false;
  for (const item of items || []) {
    const id = Number(item?.id) || 0;
    if (!id) continue;
    const type = item.tmdbType === "tv" || item.mediaType === "series" ? "tv" : "movie";
    const key = availabilityKey(type, id);
    const prev = map.get(key);
    if (prev && entryState(prev, now) === "confirmed") continue;
    // Never override a fresher confirmed-empty with index seeding alone:
    // a full client scan outranks the index.
    if (prev && entryState(prev, now) === "empty" && source !== "client") continue;
    map.set(key, recordPositive(prev || null, now, source, 1));
    changed = true;
  }
  if (changed) schedulePersist();
}

function summaryType(item: any): string {
  return item?.tmdbType === "tv" || item?.mediaType === "series" ? "tv" : "movie";
}

/** Filter poster summaries, counting shown/hidden per category. */
export function filterByAvailability<T extends { id?: any }>(
  items: T[],
  category: string,
): { items: T[]; hidden: number } {
  const now = Date.now();
  let hidden = 0;
  const kept = (items || []).filter((item) => {
    const id = Number(item?.id) || 0;
    if (!id) return true;
    const hide = isHidden(map.get(availabilityKey(summaryType(item), id)) || null, now, HIDE_ENABLED);
    if (hide) hidden++;
    return !hide;
  });
  const c = counters.get(category) || { shown: 0, hidden: 0, lastAt: 0 };
  c.shown += kept.length;
  c.hidden += hidden;
  c.lastAt = now;
  counters.set(category, c);
  if (hidden > 0) schedulePersist();
  return { items: kept, hidden };
}

/** Filter episode rows of one work/season, keeping original episode numbers. */
export function filterEpisodesByAvailability<T extends { episodeNumber?: any }>(
  episodes: T[],
  type: string,
  id: number,
  season: number,
): { items: T[]; hidden: number } {
  const now = Date.now();
  let hidden = 0;
  const kept = (episodes || []).filter((ep) => {
    const epNum = Number(ep?.episodeNumber) || 0;
    if (!epNum) return true;
    const hide = isHidden(map.get(availabilityKey(type, id, season, epNum)) || null, now, HIDE_ENABLED);
    if (hide) hidden++;
    return !hide;
  });
  // Never hide every episode of a season: if all are confirmed empty the
  // work itself is the problem, and an empty screen helps nobody.
  if (kept.length === 0 && (episodes || []).length > 0) {
    return { items: episodes, hidden: 0 };
  }
  return { items: kept, hidden };
}

export function availabilityStats(): any {
  const now = Date.now();
  let confirmed = 0;
  let empty = 0;
  let unknown = 0;
  for (const entry of map.values()) {
    const s = entryState(entry, now);
    if (s === "confirmed") confirmed++;
    else if (s === "empty") empty++;
    else unknown++;
  }
  return {
    hideEnabled: HIDE_ENABLED,
    entries: map.size,
    confirmed,
    confirmedEmpty: empty,
    unknown,
    categories: Object.fromEntries(counters),
  };
}

/**
 * Background revalidation, one entry per tick: expired empty entries are
 * re-checked against the verified index / live vault (descriptor knowledge
 * only, no media fetching through the VPS). A hit un-hides the title;
 * a miss simply lets the entry stay expired (shown) until a client scan
 * re-confirms it empty.
 */
export function startAvailabilityRevalidation(check: (type: string, id: number) => boolean): void {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of map) {
      if (key.includes(":s")) continue;
      if (entry.state !== "empty" || entryState(entry, now) !== "unknown") continue;
      const [type, idRaw] = key.split(":");
      const id = Number(idRaw) || 0;
      if (!id) continue;
      try {
        if (check(type, id)) {
          map.set(key, recordPositive(entry, now, "revalidate", 1));
          schedulePersist();
        } else {
          // Mark checked so the next tick moves on; stays unknown/shown.
          map.set(key, { ...entry, state: "unknown", failures: 0, updatedAt: now });
          schedulePersist();
        }
      } catch {}
      break; // one per tick, no pressure
    }
  }, 30_000);
  timer.unref?.();
}
