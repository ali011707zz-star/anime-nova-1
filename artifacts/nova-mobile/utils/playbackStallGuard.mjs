/**
 * Pure mid-episode stall watchdog logic for RiftPlayer.
 * Ensures mid-episode buffering stalls (where ExoPlayer drops isPlaying=false
 * while userPaused=false) are still detected, nudged once, and failed over cleanly.
 */

export function shouldMonitorPlaybackStall({
  isPlaying = false,
  userPaused = false,
  hasStartedPlayback = false,
  isError = false,
  isEnded = false,
  isLocalPlayback = false,
  duration = 0,
  isDragging = false,
  pendingSeek = null,
  nowMs = Date.now(),
} = {}) {
  if (isError || isEnded || isLocalPlayback || !(duration > 0)) return false;
  if (isDragging || userPaused) return false;
  if (pendingSeek && typeof pendingSeek.expiresAt === "number" && nowMs < pendingSeek.expiresAt) {
    return false;
  }
  return Boolean(isPlaying || hasStartedPlayback);
}

export function evaluateStallAction({
  pos = 0,
  lastPos = -1,
  lastAt = 0,
  nowMs = Date.now(),
  nudgeTried = false,
  stallTimeoutMs = 25_000,
  stallRecoveryMs = 12_000,
} = {}) {
  if (pos > lastPos + 0.1) {
    return {
      action: "progress",
      nextLastPos: pos,
      nextLastAt: nowMs,
      nextNudgeTried: false,
    };
  }
  if (!(lastAt > 0)) {
    return {
      action: "arm",
      nextLastPos: pos,
      nextLastAt: nowMs,
      nextNudgeTried: nudgeTried,
    };
  }
  const threshold = nudgeTried ? stallRecoveryMs : stallTimeoutMs;
  if (nowMs - lastAt > threshold) {
    if (!nudgeTried) {
      return {
        action: "nudge",
        nextLastPos: pos,
        nextLastAt: nowMs,
        nextNudgeTried: true,
      };
    }
    return {
      action: "failover",
      nextLastPos: -1,
      nextLastAt: 0,
      nextNudgeTried: false,
    };
  }
  return {
    action: "wait",
    nextLastPos: lastPos,
    nextLastAt: lastAt,
    nextNudgeTried: nudgeTried,
  };
}
