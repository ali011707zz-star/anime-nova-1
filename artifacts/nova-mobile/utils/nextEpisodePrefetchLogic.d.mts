export const PREFETCH_WINDOW_SEC: number;
export const PREFETCH_MIN_REMAINING_SEC: number;
export const PREFETCH_ENTRY_TTL_MS: number;
export const PREFETCH_EXPIRY_MARGIN_MS: number;
export const PREFETCH_FAILURE_COOLDOWN_MS: number;
export const PREFETCH_MAX_ENTRIES: number;
export const MANIFEST_MAX_BYTES: number;

export function isMeteredConnection(connection?: {
  saveData?: boolean;
  effectiveType?: string;
} | null): boolean;
export function currentConnection(): { saveData?: boolean; effectiveType?: string } | null;

export function shouldPrefetchNextEpisode(opts?: {
  position?: number;
  duration?: number;
  previousPosition?: number;
  hasNextEpisode?: boolean;
  enabled?: boolean;
  appActive?: boolean;
  metered?: boolean;
  windowSec?: number;
}): boolean;

export function parseSignedExpiryMs(url?: string | null): number | null;
export function entryExpiresAtMs(opts: {
  fetchedAtMs: number;
  url?: string;
  ttlMs?: number;
}): number;
export function isEntryFresh(
  entry?: { expiresAtMs: number } | null,
  nowMs?: number,
  marginMs?: number,
): boolean;

export function probeManifestOnly(
  url: string,
  opts?: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
    kindHint?: "hls" | "progressive";
    maxBytes?: number;
    timeoutMs?: number;
  },
): Promise<{ ok: boolean; status: number; kind: string; bytesRead: number }>;

export function selectVariantPlaylist(masterText: string, quality?: string): string | null;

export interface PrefetchEntry<T = any> {
  value: T;
  url: string;
  fetchedAtMs: number;
  expiresAtMs: number;
}

export interface NextEpisodePrefetcher {
  start<T>(
    key: string,
    resolver: (signal: AbortSignal) => Promise<{ value: T; url?: string } | null>,
  ): Promise<PrefetchEntry<T> | null> | null;
  cancel(): boolean;
  take<T>(key: string, opts?: { waitMs?: number }): Promise<PrefetchEntry<T> | null>;
  peek<T>(key: string): PrefetchEntry<T> | null;
  readonly inFlightKey: string | null;
  readonly size: number;
}

export function createNextEpisodePrefetcher(opts?: {
  now?: () => number;
  ttlMs?: number;
  failureCooldownMs?: number;
  maxEntries?: number;
}): NextEpisodePrefetcher;

export const nextEpisodePrefetcher: NextEpisodePrefetcher;
export function cancelNextEpisodePrefetch(): boolean;
