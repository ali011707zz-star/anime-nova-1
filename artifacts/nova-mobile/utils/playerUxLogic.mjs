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
export function resolveDoubleTapSide(explicitSide, pageX, containerWidth) {
  if (explicitSide === "L" || explicitSide === "R") return explicitSide;
  const width = Number(containerWidth);
  const x = Number(pageX);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(x)) return "R";
  return x < width / 2 ? "L" : "R";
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
  if (progressTag !== null && nativeTag !== null) {
    if (nativeTag === progressTag) return true;
    if (otherTags.includes(nativeTag)) return false;
  }
  if (
    s.allowProgressPreferred &&
    nativeTag === null &&
    (!s.lastFocusedOtherAt || s.lastFocusedOtherAt < (s.controlsShownAt || 0))
  ) {
    return true;
  }
  return false;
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
