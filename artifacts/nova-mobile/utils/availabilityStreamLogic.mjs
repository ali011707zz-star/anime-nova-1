const PHONE_ONLY_SITES = new Set([
  "animerift_cr2",
  "animerift_bbz",
  "animerift_cr2_dub",
  "donghua_ax",
  "donghua_ak",
  "donghua_ds",
  "anime4up2_hard",
]);

export function isPhoneOnlySite(site) {
  return PHONE_ONLY_SITES.has(String(site || "").trim().toLowerCase());
}

export function hasServerAvailabilityRows(slots) {
  if (!slots || typeof slots !== "object") return false;
  for (const [site, tiers] of Object.entries(slots)) {
    if (isPhoneOnlySite(site)) continue;
    if (tiers && typeof tiers === "object" && Object.keys(tiers).length > 0) {
      return true;
    }
  }
  return false;
}

export function shouldUseCachedHintsAsComplete(cachedHints) {
  return hasServerAvailabilityRows(cachedHints);
}

export function shouldCacheAvailabilityHints({
  sawDone = false,
  requestFailed = false,
  timedOut = false,
  receivedServerRow = false,
  slots = null,
}) {
  if (!sawDone || requestFailed || timedOut) return false;
  return Boolean(receivedServerRow) && hasServerAvailabilityRows(slots);
}

export function shouldAutoRetryServerAvailability({
  receivedServerRow = false,
  timedOut = false,
  requestFailed = false,
  alreadyRetried = false,
}) {
  if (alreadyRetried) return false;
  if (receivedServerRow) return false;
  return Boolean(timedOut || requestFailed);
}
