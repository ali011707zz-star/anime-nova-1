export function evaluateAvailabilityEarlyStop(params: {
  siteCount?: number;
  hardsubCount?: number;
  elapsedSinceFirstMs?: number;
  totalElapsedMs?: number;
}): boolean;

export function shouldEmitIncompleteScan(params: {
  providerQueueFinished?: boolean;
  earlyStopped?: boolean;
  timedOutCount?: number;
  foundSiteCount?: number;
}): boolean;
