export function isPhoneOnlySite(site: string): boolean;

export function hasServerAvailabilityRows(
  slots: Record<string, Record<string, any> | undefined> | null | undefined,
): boolean;

export function shouldUseCachedHintsAsComplete(
  cachedHints: Record<string, Record<string, any> | undefined> | null | undefined,
): boolean;

export function shouldCacheAvailabilityHints(params: {
  sawDone?: boolean;
  requestFailed?: boolean;
  timedOut?: boolean;
  receivedServerRow?: boolean;
  slots?: Record<string, Record<string, any> | undefined> | null;
}): boolean;

export function shouldAutoRetryServerAvailability(params: {
  receivedServerRow?: boolean;
  timedOut?: boolean;
  requestFailed?: boolean;
  alreadyRetried?: boolean;
}): boolean;
