export type ThrottledPlaybackHostKind = "kawaii" | "aw" | "foupix" | "megamax";

export const PLAYBACK_PARALLEL_PROFILE: Readonly<{
  workers: number;
  minWorkers: number;
  maxWorkers: number;
  chunkSize: number;
  firstChunkSize: number;
  maxAheadChunks: number;
  hostMaxConcurrent: number;
  hostMinStartIntervalMs: number;
}>;

export function classifyThrottledPlaybackHost(
  rawUrl: string,
): ThrottledPlaybackHostKind | null;

export function clampPlaybackWorkers(workers?: number): number;

export interface HostGate {
  acquire(host: string, signal?: AbortSignal): Promise<() => void>;
  snapshot(host: string): { active: number; queued: number };
}

export function createHostGate(options: {
  maxConcurrent: number;
  minStartIntervalMs: number;
}): HostGate;

export const playbackHostGate: HostGate;
