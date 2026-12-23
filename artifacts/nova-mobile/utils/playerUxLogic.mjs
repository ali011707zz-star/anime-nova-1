/**
 * Pure, testable UX logic for RiftPlayer (Phone & Android TV):
 * - Overlapping-safe subtitle cue lookup + ExoPlayer zero-glitch guard
 * - Deterministic 50/50 physical left/right double-tap seek resolution
 * - Layered Android TV Back/Exit button state machine
 */

/**
 * Find the active subtitle cue at timestamp ct (seconds) from a start-sorted cue list.
 * Unlike naive binary search (which checks only cues[hi].end >= ct and returns null
 * whenever a short overlapping cue finishes inside a longer cue), this scans backward
 * across overlapping candidates so active dialogue never flickers out.
 */
export function findActiveSubtitleCue(sortedCues, ct) {
  if (!Array.isArray(sortedCues) || sortedCues.length === 0 || !Number.isFinite(ct)) {
    return null;
  }
  let lo = 0;
  let hi = sortedCues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedCues[mid].start <= ct) lo = mid + 1;
    else hi = mid - 1;
  }
  if (hi < 0) return null;
  // Scan backward up to 16 cues to catch longer overlapping cues still active at ct
  const minIdx = Math.max(0, hi - 16);
  for (let i = hi; i >= minIdx; i--) {
    const cue = sortedCues[i];
    if (cue && cue.start <= ct && cue.end >= ct) {
      return cue;
    }
  }
  return null;
}

/**
 * Guard against Android TV ExoPlayer transient 0 / NaN currentTime reads during
 * playback or buffering, which otherwise cause subtitles to blink off and on.
 */
export function resolveStableSubtitleTime(rawCt, lastValidCt, isPlaying) {
  const num = Number(rawCt);
  if (!Number.isFinite(num) || num < 0) {
    return Number.isFinite(lastValidCt) && lastValidCt >= 0 ? lastValidCt : null;
  }
  if (num <= 0.05 && isPlaying && Number.isFinite(lastValidCt) && lastValidCt > 2.0) {
    return lastValidCt;
  }
  return num;
}

/**
 * Resolve physical left ("L" = rewind) vs right ("R" = forward) for double-tap seek.
 * Explicit physical zone press always wins over pageX math so landscape rotation or
 * RTL layout never causes left-side taps to jump forward.
 */
export function resolveDoubleTapSide(explicitSide, pageX, containerWidth, containerLeft = 0) {
  if (explicitSide === "L" || explicitSide === "R") return explicitSide;
  const width = Number(containerWidth);
  const left = Number.isFinite(Number(containerLeft)) ? Number(containerLeft) : 0;
  const x = Number(pageX) - left;
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(x)) return "R";
  return x < width / 2 ? "L" : "R";
}

/**
 * Pure double-tap & rapid-chain tap state machine for RiftPlayer mobile.
 * - Normal double-taps up to doubleTapWindowMs (default 340ms) trigger immediately
 *   without being invalidated by the single-tap controls toggle timer.
 * - Rapid subsequent taps on the same side within chainWindowMs (default 680ms)
 *   seamlessly chain additional seeks (+20s, +30s, ...).
 */
export function evaluatePlayerTap({
  now,
  side,
  lastTap,
  lastDoubleTap,
  doubleTapWindowMs = 340,
  chainWindowMs = 680,
}) {
  const t = Number(now) || 0;
  if (
    lastTap &&
    lastTap.side === side &&
    t >= lastTap.time &&
    t - lastTap.time <= doubleTapWindowMs
  ) {
    return {
      action: "double_tap",
      side,
      chainCount: 1,
      nextLastTap: null,
      nextLastDoubleTap: { time: t, side, count: 1 },
    };
  }
  if (
    lastDoubleTap &&
    lastDoubleTap.side === side &&
    t >= lastDoubleTap.time &&
    t - lastDoubleTap.time <= chainWindowMs
  ) {
    const nextCount = (Number(lastDoubleTap.count) || 1) + 1;
    return {
      action: "double_tap",
      side,
      chainCount: nextCount,
      nextLastTap: null,
      nextLastDoubleTap: { time: t, side, count: nextCount },
    };
  }
  return {
    action: "schedule_single_tap",
    side,
    chainCount: 0,
    nextLastTap: { time: t, side },
    nextLastDoubleTap: null,
  };
}

/**
 * Determine what Android hardware Back / TV Exit button should do.
 * On Android TV, if player controls are visible (and no modal is open),
 * the first Back press hides controls instead of exiting the video.
 */
export function resolveTvBackAction(state) {
  const s = state || {};
  if (s.showSubPanel) return "close_sub_panel";
  if (s.showFitMenu) return "close_fit_menu";
  if (s.showSpeedMenu) return "close_speed_menu";
  if (s.tvMode && s.showControls && !s.isLocked && !s.error && !s.isEnded) {
    return "hide_controls";
  }
  return "exit_player";
}

/**
 * Determine whether Android TV focus is currently on the player progress bar.
 * Combines JS Pressable.onFocus state, native Android MainActivity viewTag
 * tracking, and a safe initial-focus fallback before any other button takes focus.
 */
export function isTvProgressBarFocused(state) {
  const s = state || {};
  if (s.progressFocused) return true;
  const progressTag = typeof s.progressTag === "number" ? s.progressTag : null;
  const nativeTag = typeof s.lastNativeFocusTag === "number" ? s.lastNativeFocusTag : null;
  const otherTags = Array.isArray(s.otherControlTags) ? s.otherControlTags : [];
  if (nativeTag !== null && otherTags.includes(nativeTag)) {
    return false;
  }
  if (progressTag !== null && nativeTag !== null && nativeTag === progressTag) {
    return true;
  }
  if (
    s.allowProgressPreferred &&
    (!s.lastFocusedOtherAt || s.lastFocusedOtherAt < (s.controlsShownAt || 0))
  ) {
    return true;
  }
  return false;
}

/**
 * Resolve seek direction (+1 forward, -1 rewind, 0 no seek) from a focus
 * transition inside a wrap-around TV progress ring (default 3 stacked layers:
 * 0 -> 1 -> 2 -> 0 = right/+1, 0 -> 2 -> 1 -> 0 = left/-1).
 * Entering from outside the ring (prevSlot === null) always returns 0.
 */
export function resolveTvRingSeekDirection(prevSlot, nextSlot, ringSize = 3) {
  if (
    typeof prevSlot !== "number" ||
    typeof nextSlot !== "number" ||
    !Number.isInteger(prevSlot) ||
    !Number.isInteger(nextSlot) ||
    prevSlot === nextSlot ||
    ringSize < 3
  ) {
    return 0;
  }
  const forwardDelta = (nextSlot - prevSlot + ringSize) % ringSize;
  if (forwardDelta === 1) return 1;
  const backwardDelta = (prevSlot - nextSlot + ringSize) % ringSize;
  if (backwardDelta === 1) return -1;
  return 0;
}

/**
 * Resolve double-back-to-exit on the Android TV main home screen.
 * First Back press at root shows a bottom exit hint; second press within windowMs exits.
 */
export function resolveTvRootBackExit({ isAppRoot, now, lastBackAt, windowMs = 2500 }) {
  if (!isAppRoot) return "navigate_back";
  const current = Number(now) || 0;
  const prev = Number(lastBackAt) || 0;
  const limit = Number(windowMs) > 0 ? Number(windowMs) : 2500;
  if (prev > 0 && current >= prev && current - prev <= limit) {
    return "exit_app";
  }
  return "show_exit_hint";
}

/**
 * Smooth, predictable TV D-pad seek step size (seconds).
 * Prevents runaway acceleration on continuous remote holds (previously +30s
 * every 70ms = ~6 minutes/sec), keeping fine 10s precision for taps and
 * gentle predictable ramping on long holds.
 */
export function computeTvSeekStep({ baseStep = 10, streakSteps = 0 }) {
  const safeBase = Math.max(5, Number(baseStep) || 10);
  const steps = Math.max(0, Number(streakSteps) || 0);
  if (steps >= 18) return Math.round(safeBase * 2);
  if (steps >= 8) return Math.round(safeBase * 1.5);
  return safeBase;
}

/**
 * Single-source throttle & duplicate-event guard for TV D-pad seeking.
 * Prevents double-firing when Android delivers the same key via novaTvKeyEvent,
 * Pressable.onKeyDown, RN TVEventHandler, or ring focus, and enforces a smooth
 * cadence during continuous holds so queued events never overshoot after release.
 */
export function shouldAcceptTvSeekEvent({
  now,
  lastEventAt = 0,
  lastEventSource = "",
  source = "",
  direction = 0,
  lastDirection = 0,
  repeatCount = 0,
  minRepeatIntervalMs = 145,
  crossSourceDedupMs = 135,
}) {
  if (direction !== 1 && direction !== -1) return false;
  const t = Number(now) || 0;
  const elapsed = t - (Number(lastEventAt) || 0);
  if (elapsed < 0) return false;
  // Drop duplicate delivery from another listener for the same press
  if (source && lastEventSource && source !== lastEventSource && direction === lastDirection && elapsed < crossSourceDedupMs) {
    return false;
  }
  // Smooth cadence for rapid holds / repeats
  if (Number(repeatCount) > 0 && elapsed < minRepeatIntervalMs) {
    return false;
  }
  // Prevent accidental double-tap bounce within 95ms from the same source
  if (elapsed < 95 && direction === lastDirection) {
    return false;
  }
  return true;
}

/** Android key codes for the remote's volume keys (up / down / mute). */
export function isRemoteVolumeKeyCode(keyCode) {
  const code = Number(keyCode);
  return code === 24 || code === 25 || code === 164;
}

/**
 * Whether a system volume change should be mirrored into the player UI.
 * On TV the system already shows its own volume indicator, and mirroring
 * every remote volume press into JS state re-renders the whole player,
 * mounts/unmounts our duplicate HUD (layout churn through the TV focus
 * engine) and re-sets player.volume on each press — on weak TV SoCs with a
 * TextureView that stalls the picture. Leave TV volume entirely to the
 * system; phones keep the in-player HUD for the physical buttons/gesture.
 */
export function shouldSyncVolumeChangeInPlayer({ tvMode } = {}) {
  return !tvMode;
}

/**
 * Choose when to commit the accumulated preview seek position to ExoPlayer.
 * - On key release (ACTION_UP): commit almost immediately (25ms) for snappy feel.
 * - While key is actively held: wait 560ms (safely past Android's ~450ms initial
 *   key-repeat delay) so ExoPlayer NEVER stalls/freezes mid-hold!
 * - Fallback when native ACTION_UP is unavailable: 230ms single press, 340ms rapid.
 */
export function getTvSeekCommitDelayMs({
  hasKeyUpEvent = false,
  isKeyHeld = false,
  isRapid = false,
}) {
  if (hasKeyUpEvent) return 25;
  if (isKeyHeld) return 560;
  return isRapid ? 340 : 230;
}
