export const EMPTY_TTL_MS: number;
export const CONFIRMED_TTL_MS: number;
export const FAILURE_SEPARATION_MS: number;
export const FAILURES_TO_HIDE: number;
export type AvailabilityEntry = {
  state: "confirmed" | "empty" | "unknown";
  failures: number;
  lastFailureAt: number;
  updatedAt: number;
  source: string;
  count: number;
};
export function availabilityKey(type: string, id: number | string, season?: number | null, episode?: number | null): string;
export function recordPositive(entry: AvailabilityEntry | null, now: number, source?: string, count?: number): AvailabilityEntry;
export function recordEmpty(entry: AvailabilityEntry | null, now: number, source?: string): AvailabilityEntry | null;
export function entryState(entry: AvailabilityEntry | null, now: number): "confirmed" | "empty" | "unknown";
export function isHidden(entry: AvailabilityEntry | null, now: number, hideEnabled: boolean): boolean;
