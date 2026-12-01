export function evaluateAvailabilityEarlyStop({
  siteCount = 0,
  hardsubCount = 0,
  elapsedSinceFirstMs = 0,
  totalElapsedMs = 0,
}) {
  const sites = Number(siteCount) || 0;
  const hardsubs = Number(hardsubCount) || 0;
  const sinceFirst = Number(elapsedSinceFirstMs) || 0;
  const total = Number(totalElapsedMs) || 0;

  if (sites >= 3 && hardsubs >= 1 && sinceFirst >= 2_500) return true;
  if (sites >= 2 && sinceFirst >= 4_000) return true;
  if (sites >= 1 && sinceFirst >= 6_000) return true;
  if (sites === 0 && total >= 10_500) return true;
  return false;
}

export function shouldEmitIncompleteScan({
  providerQueueFinished = true,
  earlyStopped = false,
  timedOutCount = 0,
  foundSiteCount = 0,
}) {
  const found = Number(foundSiteCount) || 0;
  const timedOut = Number(timedOutCount) || 0;
  if (earlyStopped && found >= 2) return false;
  if (!providerQueueFinished) return true;
  return timedOut > 0 && found === 0;
}
