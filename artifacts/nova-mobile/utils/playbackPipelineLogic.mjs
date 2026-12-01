/**
 * Pure pipeline logic for active anime sources on v1.0.11:
 *  - Accurate per-site timeouts (fixes the Math.max(60s, siteTimeout) bug)
 *  - Phone-direct site classification (consistent across availability, cache & UI)
 *  - Seamless cross-site auto-fallback within the same quality when a server fails
 */

const PHONE_DIRECT_SITES = new Set([
  "animerift_cr2",
  "animerift_bbz",
  "animerift_cr2_dub",
  "anifox",
  "anime4up2_hard",
  "donghua_ax",
  "donghua_ak",
  "donghua_ds",
]);

export function isPhoneDirectSite(site) {
  return PHONE_DIRECT_SITES.has(String(site || "").trim().toLowerCase());
}

/**
 * Uses the site's specific timeout when configured (instead of Math.max with a
 * huge 60s default, which silently disabled all faster per-site timeouts).
 */
export function resolveSiteTimeoutMs(site, siteTimeoutMap, fallbackMs = 30_000) {
  const key = String(site || "").trim().toLowerCase();
  const specific = siteTimeoutMap && typeof siteTimeoutMap[key] === "number"
    ? siteTimeoutMap[key]
    : 0;
  if (specific > 0) return specific;
  return Number(fallbackMs) > 0 ? Number(fallbackMs) : 30_000;
}

/**
 * Selects the next available active site in the same quality tier when a user's
 * selected server fails completely, respecting blocked sites, audio tab, Donghua
 * rules, and a strict retry cap so playback never loops.
 */
export function pickNextCrossSiteFallback({
  failedSite,
  quality,
  availableSlots = {},
  blockedSites = new Set(),
  triedSites = [],
  pickerOrder = [],
  maxHops = 2,
  isAllowedSite = null,
}) {
  if (!quality) return null;
  const tried = new Set(
    [failedSite, ...(Array.isArray(triedSites) ? triedSites : [])]
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean),
  );
  // tried already includes initial failedSite, so maxHops additional sites means
  // total distinct sites tried <= maxHops + 1.
  if (tried.size > maxHops) return null;

  const orderMap = new Map(
    (Array.isArray(pickerOrder) ? pickerOrder : []).map((s, idx) => [String(s).toLowerCase(), idx]),
  );

  const candidates = Object.entries(availableSlots || {})
    .filter(([site, tiers]) => {
      const key = String(site || "").trim().toLowerCase();
      if (!key || !tiers || !tiers[quality]) return false;
      if (tried.has(key)) return false;
      if (blockedSites && typeof blockedSites.has === "function" && blockedSites.has(key)) return false;
      if (typeof isAllowedSite === "function" && !isAllowedSite(key)) return false;
      return true;
    })
    .map(([site]) => site)
    .sort((a, b) => {
      const ai = orderMap.has(a.toLowerCase()) ? orderMap.get(a.toLowerCase()) : Number.MAX_SAFE_INTEGER;
      const bi = orderMap.has(b.toLowerCase()) ? orderMap.get(b.toLowerCase()) : Number.MAX_SAFE_INTEGER;
      return ai - bi;
    });

  return candidates[0] || null;
}
