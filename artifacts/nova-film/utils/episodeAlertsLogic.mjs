// Per-title episode-alert keys for NOVA FILM, mirroring Anime NOVA's
// episodeAlertsLogic but scoped to film sections only. The server
// (/api/push/alerts/toggle, film app scope) accepts these kinds; the
// animation kind is the one with a live film-scope dispatcher today
// (new animation titles), so the bell is only shown there.
export const ALLOWED_ALERT_KINDS = new Set([
  "animation",
  "film",
  "drama",
  "stardima",
]);

export function normalizeAlertKind(kind) {
  const k = String(kind || "").trim().toLowerCase();
  return ALLOWED_ALERT_KINDS.has(k) ? k : "animation";
}

export function normalizeAlertContentKey(contentKind, contentKey) {
  const raw = String(contentKey || "").trim();
  if (!raw) return "";
  return raw.toLowerCase();
}

export function makeAlertKey(contentKind, contentKey) {
  const kind = normalizeAlertKind(contentKind);
  const key = normalizeAlertContentKey(kind, contentKey);
  if (!key) return "";
  return `${kind}::${key}`;
}
