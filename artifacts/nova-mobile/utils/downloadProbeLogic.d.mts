export const MIN_PLAUSIBLE_EPISODE_BYTES: number;
export const MP4_PROBE_RANGE_BYTES: number;
export const MP4_CHUNK_BYTES: number;
export const PROGRESS_CAP_BEFORE_VERIFY: number;
export function headLooksLikeVideo(bytes: Uint8Array | null | undefined): boolean;
export function headLooksLikeTextPayload(bytes: Uint8Array | null | undefined): boolean;
export function parseContentRange(value: string | null | undefined): { start: number; end: number; total: number } | null;
export interface Mp4ProbeResult {
  verdict: "ok" | "fake" | "unknown";
  reason: string;
  messageAr: string;
  totalBytes: number;
  rangeSupported: boolean;
  status: number;
}
export function evaluateMp4Probe(input: {
  status?: number;
  contentType?: string | null;
  contentRange?: string | null;
  contentLength?: number;
  headBytes?: Uint8Array | null;
}): Mp4ProbeResult;
export function planMp4Multipart(totalBytes: number, opts?: { chunkBytes?: number; maxWorkers?: number }): {
  workers: number; chunkBytes: number; chunkCount: number;
  chunks: Array<{ index: number; start: number; end: number }>;
};
export function multipartDoneBytes(doneFlags: boolean[], totalBytes: number, chunkBytes?: number): number;
export function cappedProgress(bytesWritten: number, totalBytes: number): number;
export function qualityBucket(quality?: string): string;
export function downloadDedupeKey(input: { animeId: number; ep: number; quality?: string }): string;
export function findDuplicateDownload<T extends { animeId: number; ep: number; quality?: string }>(entries: T[], candidate: { animeId: number; ep: number; quality?: string }): T | null;
export function checkFreeSpace(input: { freeBytes?: number; neededBytes?: number; marginBytes?: number }): { ok: boolean; reason: string; messageAr?: string };
export function classifyFetchFailure(input: { status?: number; errorName?: string; message?: string }): { kind: string; retrySameUrl: boolean; reResolve: boolean; messageAr: string };
export function retryDelayMs(attempt: number, opts?: { baseMs?: number; capMs?: number; retryAfterSec?: number }): number;
export function validateSegmentBytes(bytes: Uint8Array | null | undefined, opts?: { expectInit?: boolean }): { ok: boolean; reason: string };
export function isDownloadStalled(input: { lastProgressAt?: number; now?: number; stallMs?: number }): boolean;
export const MAX_STALL_RESUME_ATTEMPTS: number;
export function planStallRecovery(input?: { attempts?: number }): "resume_same_engine" | "fallback_keep_partial";

export function computeIdleTimeoutMs(kind?: "mp4" | "hls", attempt?: number): number;
export function shouldTriggerInPlaceLinkRefresh(status?: number, message?: string): boolean;
export function computeAdaptiveMp4ChunkBytes(totalBytes: number, failedAttempts?: number): number;
export function isTransientStreamResetError(errOrMsg: unknown): boolean;
export function formatDownloadErrorAr(errOrMsg: unknown, fallbackAr?: string): string;
export function isMovieBoxCdnHost(url: string): boolean;
export function applyDirectDownloadHeaders(targetUrl: string, headers?: Record<string, string>): Record<string, string>;
export function isExpiredOrRejectedDownloadReason(reason?: string | null): boolean;
export function buildFreshRecoveryQueue(primarySite?: string | null, fallbackSites?: Array<string | undefined | null>): string[];
