import test from "node:test";
import assert from "node:assert/strict";
import { shouldMonitorPlaybackStall, evaluateStallAction } from "./playbackStallGuard.mjs";

test("keeps monitoring mid-episode stall even when ExoPlayer drops isPlaying=false during buffering", () => {
  assert.equal(
    shouldMonitorPlaybackStall({
      isPlaying: false,
      userPaused: false,
      hasStartedPlayback: true,
      isError: false,
      isEnded: false,
      isLocalPlayback: false,
      duration: 1400,
      isDragging: false,
      pendingSeek: null,
      nowMs: 100_000,
    }),
    true,
  );

  // User explicitly paused -> must NOT monitor or trigger false stall
  assert.equal(
    shouldMonitorPlaybackStall({
      isPlaying: false,
      userPaused: true,
      hasStartedPlayback: true,
      duration: 1400,
      nowMs: 100_000,
    }),
    false,
  );

  // Active unexpired user seek -> pause stall detection; expired seek -> resume monitoring
  assert.equal(
    shouldMonitorPlaybackStall({
      isPlaying: false,
      userPaused: false,
      hasStartedPlayback: true,
      duration: 1400,
      pendingSeek: { target: 300, expiresAt: 105_000 },
      nowMs: 100_000,
    }),
    false,
  );
  assert.equal(
    shouldMonitorPlaybackStall({
      isPlaying: false,
      userPaused: false,
      hasStartedPlayback: true,
      duration: 1400,
      pendingSeek: { target: 300, expiresAt: 99_000 },
      nowMs: 100_000,
    }),
    true,
  );
});

test("evaluates progress -> arm -> wait -> nudge -> failover cleanly", () => {
  const t0 = 50_000;
  const r1 = evaluateStallAction({ pos: 120, lastPos: 118, lastAt: t0 - 1000, nowMs: t0, nudgeTried: false });
  assert.equal(r1.action, "progress");
  assert.equal(r1.nextLastPos, 120);
  assert.equal(r1.nextLastAt, t0);

  // Frozen at 120s for 10s -> wait
  const r2 = evaluateStallAction({ pos: 120, lastPos: 120, lastAt: t0, nowMs: t0 + 10_000, nudgeTried: false, stallTimeoutMs: 25_000 });
  assert.equal(r2.action, "wait");

  // Frozen at 120s past 25s -> nudge once
  const r3 = evaluateStallAction({ pos: 120, lastPos: 120, lastAt: t0, nowMs: t0 + 26_000, nudgeTried: false, stallTimeoutMs: 25_000 });
  assert.equal(r3.action, "nudge");
  assert.equal(r3.nextNudgeTried, true);

  // Still frozen 13s after nudge -> failover
  const r4 = evaluateStallAction({ pos: 120, lastPos: 120, lastAt: t0 + 26_000, nowMs: t0 + 39_000, nudgeTried: true, stallRecoveryMs: 12_000 });
  assert.equal(r4.action, "failover");
  assert.equal(r4.nextNudgeTried, false);
});
