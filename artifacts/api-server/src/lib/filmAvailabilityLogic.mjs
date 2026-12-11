// Availability map logic for Nova Film: hide only confirmed-empty titles.
// States: "confirmed" (has servers), "empty" (confirmed empty, hide),
// "unknown" (never checked / one failure / expired — always shown).

export const EMPTY_TTL_MS = 36 * 60 * 60 * 1000; // 36h
export const CONFIRMED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7d
export const FAILURE_SEPARATION_MS = 30 * 60 * 1000; // failures must be >=30min apart
export const FAILURES_TO_HIDE = 2;

export function availabilityKey(type, id, season, episode) {
  const t = type === "tv" ? "tv" : "movie";
  const base = `${t}:${Number(id) || 0}`;
  if (season == null || episode == null) return base;
  return `${base}:s${Math.max(1, Number(season) || 1)}e${Math.max(1, Number(episode) || 1)}`;
}

// entry: { state, failures, lastFailureAt, updatedAt, source, count }
export function recordPositive(entry, now, source, count) {
  return {
    state: "confirmed",
    failures: 0,
    lastFailureAt: 0,
    updatedAt: now,
    source: String(source || "client"),
    count: Math.max(1, Number(count) || 1),
  };
}

export function recordEmpty(entry, now, source) {
  const prev = entry && typeof entry === "object" ? entry : null;
  // A confirmed title needs the same two separated failures to flip.
  const prevFailures = prev && now - (prev.updatedAt || 0) < EMPTY_TTL_MS ? Number(prev.failures) || 0 : 0;
  const lastFailureAt = prev ? Number(prev.lastFailureAt) || 0 : 0;
  if (lastFailureAt && now - lastFailureAt < FAILURE_SEPARATION_MS) {
    // Too close to the previous failure: not an independent confirmation.
    return prev;
  }
  const failures = prevFailures + 1;
  return {
    state: failures >= FAILURES_TO_HIDE ? "empty" : "unknown",
    failures,
    lastFailureAt: now,
    updatedAt: now,
    source: String(source || "client"),
    count: 0,
  };
}

export function entryState(entry, now) {
  if (!entry || typeof entry !== "object") return "unknown";
  const age = now - (Number(entry.updatedAt) || 0);
  if (entry.state === "confirmed") return age < CONFIRMED_TTL_MS ? "confirmed" : "unknown";
  if (entry.state === "empty") return age < EMPTY_TTL_MS ? "empty" : "unknown";
  return "unknown";
}

export function isHidden(entry, now, hideEnabled) {
  if (!hideEnabled) return false;
  return entryState(entry, now) === "empty";
}
