/**
 * Position math for the black-screen special NovaMedia3 player.
 *
 * Native progress events normally arrive every 500ms and re-anchor the
 * position. If an event is delayed or dropped, the bar/subtitles must keep
 * moving with the wall clock while playback is actually playing instead of
 * freezing at the last anchor (which also made the stall guard seek back
 * to the frozen position and repeat the scene).
 */
export function extrapolatePosition({ anchorPos, anchorAt, now, rate = 1, playing, ready, duration = 0 }) {
  const base = Number.isFinite(anchorPos) && anchorPos > 0 ? anchorPos : 0;
  if (!playing || !ready) return base;
  const elapsed = Math.max(0, (Number(now) - Number(anchorAt)) / 1000);
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const pos = base + elapsed * safeRate;
  return duration > 0 ? Math.min(pos, duration) : pos;
}

/**
 * A pending seek freezes the displayed bar at its target until native
 * playback confirms it. Once playback is playing past the target, the seek
 * has been overtaken and the freeze must release no matter how far past it
 * playback has moved; otherwise the bar stays stuck while scenes and
 * subtitles advance.
 */
export function shouldReleasePendingSeek({ pos, target, playing, tolerance = 1.5 }) {
  if (!Number.isFinite(pos) || !Number.isFinite(target)) return false;
  if (Math.abs(pos - target) <= tolerance) return true;
  return Boolean(playing) && pos > target + tolerance;
}
