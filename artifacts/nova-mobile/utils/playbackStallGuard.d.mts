export interface PlaybackStallMonitorInput {
  isPlaying?: boolean;
  userPaused?: boolean;
  hasStartedPlayback?: boolean;
  isError?: boolean;
  isEnded?: boolean;
  isLocalPlayback?: boolean;
  duration?: number;
  isDragging?: boolean;
  pendingSeek?: { target: number; expiresAt: number } | null;
  nowMs?: number;
}

export interface PlaybackStallEvalInput {
  pos?: number;
  lastPos?: number;
  lastAt?: number;
  nowMs?: number;
  nudgeTried?: boolean;
  stallTimeoutMs?: number;
  stallRecoveryMs?: number;
}

export interface PlaybackStallEvalResult {
  action: "progress" | "arm" | "wait" | "nudge" | "failover";
  nextLastPos: number;
  nextLastAt: number;
  nextNudgeTried: boolean;
}

export function shouldMonitorPlaybackStall(input?: PlaybackStallMonitorInput): boolean;
export function evaluateStallAction(input?: PlaybackStallEvalInput): PlaybackStallEvalResult;
