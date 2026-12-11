export function isNovaVipDownloadSource(source: string | {
  site?: string;
  serverId?: string;
  sourceId?: string;
  label?: string;
  name?: string;
  server?: string;
  serverName?: string;
  url?: string;
  directUrl?: string;
  proxyUrl?: string;
  hlsManifestUrl?: string;
} | null | undefined): boolean;
export function isHlsDownloadCandidate(input: {
  url?: string;
  hlsManifestUrl?: string;
}): boolean;

export function shouldUseNativeDownloadManager(input: {
  platformOs: string;
  hasNativeModule: boolean;
  url: string;
  hlsManifestUrl?: string;
}): boolean;

export function canReconcileNativeRecordWithoutCancel(
  existingEntry: { nativeJobId?: number } | undefined | null,
  nativeRecord: { jobId: number } | undefined | null,
): boolean;

export function shouldFinalizeNativeDownload(input: {
  status: string;
  bytesWritten: number;
  totalBytes: number;
  diskBytes: number;
  stablePolls: number;
}): boolean;

export function pickQueuedEntriesToStart<T extends {
  status: string;
  queued?: boolean;
  nativeJobId?: number;
}>(entries: T[], maxConcurrent?: number): T[];
export function isDubbedStreamProxyUrl(rawUrl: string): boolean;
export function prepareDownloadRequestUrl(rawUrl: string): string;
export function unwrapVpsProxyUrl(rawUrl: string): { url: string; headers: Record<string, string> } | null;
export function isVpsProxyWrapperUrl(rawUrl: string): boolean;
export function pickDownloadAlternatives<T extends { url?: string; quality?: string; site?: string; label?: string; name?: string; server?: string; serverName?: string; directUrl?: string; proxyUrl?: string; hlsManifestUrl?: string }>(
  sources: T[], chosenUrl: string, chosenQuality: string, cap?: number,
): T[];
