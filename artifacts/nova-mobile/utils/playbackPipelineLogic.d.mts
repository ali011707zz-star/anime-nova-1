export function isPhoneDirectSite(site: string): boolean;

export function resolveSiteTimeoutMs(
  site: string,
  siteTimeoutMap: Record<string, number>,
  fallbackMs?: number,
): number;

export function pickNextCrossSiteFallback<Q extends string = string>(params: {
  failedSite: string;
  quality: Q;
  availableSlots: Record<string, Partial<Record<Q, unknown>>>;
  blockedSites?: Set<string>;
  triedSites?: string[];
  pickerOrder?: string[];
  maxHops?: number;
  isAllowedSite?: ((site: string) => boolean) | null;
}): string | null;
