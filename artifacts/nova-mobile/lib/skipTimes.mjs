const INTRO_TYPES = new Set(["op", "opening", "intro"]);
const OUTRO_TYPES = new Set(["ed", "ending", "outro"]);

function readFiniteNumber(value) {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  if (typeof value === "string" && !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readInterval(value) {
  if (!value || typeof value !== "object") return undefined;
  const nested = value.interval ?? value.timestamps ?? value.time ?? value;
  if (!nested || typeof nested !== "object") return undefined;

  const start = readFiniteNumber(
    nested.start_time ?? nested.startTime ?? nested.start
      ?? nested.from ?? value.start_time ?? value.startTime ?? value.start,
  );
  const end = readFiniteNumber(
    nested.end_time ?? nested.endTime ?? nested.end
      ?? nested.to ?? value.end_time ?? value.endTime ?? value.end,
  );
  if (start === undefined || end === undefined) return undefined;
  return { start, end };
}

/**
 * Normalize and validate a provider/source timing. When duration is known,
 * reject timings outside the current media rather than clamping bad metadata.
 */
export function validateSkipInterval(value, duration = 0) {
  const interval = readInterval(value);
  if (!interval || interval.start < 0 || interval.end <= 0 || interval.end <= interval.start) {
    return undefined;
  }
  if (Number.isFinite(duration) && duration > 0) {
    // A one-second tolerance accounts for container rounding without accepting
    // timings from a different episode or a wildly incorrect runtime.
    if (interval.start >= duration || interval.end > duration + 1) return undefined;
  }
  return interval;
}

/**
 * Resolve each segment independently. Source timing always wins for that
 * segment; a missing/invalid intro does not affect a valid outro, or vice versa.
 */
export function resolveSkipTimes({
  sourceIntroProp,
  sourceIntro,
  sourceOutroProp,
  sourceOutro,
  fetchedIntro,
  fetchedOutro,
  duration = 0,
}) {
  return {
    intro: validateSkipInterval(sourceIntroProp, duration)
      ?? validateSkipInterval(sourceIntro, duration)
      ?? validateSkipInterval(fetchedIntro, duration)
      ?? null,
    outro: validateSkipInterval(sourceOutroProp, duration)
      ?? validateSkipInterval(sourceOutro, duration)
      ?? validateSkipInterval(fetchedOutro, duration)
      ?? null,
  };
}

function typeTokens(result) {
  const values = [
    result?.skip_type,
    result?.skipType,
    result?.type,
    result?.kind,
    result?.category,
    ...(Array.isArray(result?.types) ? result.types : []),
  ];
  return values.flatMap(value => {
    if (typeof value === "string") return [value.toLowerCase().trim()];
    if (value && typeof value === "object") {
      return [value.name, value.type, value.id]
        .filter(item => typeof item === "string")
        .map(item => item.toLowerCase().trim());
    }
    return [];
  });
}

function resultHasType(result, accepted) {
  return typeTokens(result).some(token => {
    if (accepted.has(token)) return true;
    return token.split(/[\s_-]+/).some(part => accepted.has(part));
  });
}

/** Parse AniSkip's partial result lists; `found` is intentionally not a gate. */
export function parseAniSkipTimes(payload) {
  const parsed = { intro: null, outro: null };
  const results = Array.isArray(payload?.results) ? payload.results : [];
  for (const result of results) {
    const interval = validateSkipInterval(result);
    if (!interval) continue;
    if (!parsed.intro && resultHasType(result, INTRO_TYPES)) parsed.intro = interval;
    if (!parsed.outro && resultHasType(result, OUTRO_TYPES)) parsed.outro = interval;
    if (parsed.intro && parsed.outro) break;
  }
  return parsed;
}

export function buildSkipScopeKey({
  anilistId,
  episode,
  title,
  sourceSite,
  sourceUrl,
  intro,
  outro,
}) {
  return JSON.stringify([
    anilistId ?? "",
    episode ?? "",
    title ?? "",
    sourceSite ?? "",
    sourceUrl ?? "",
    intro?.start ?? "",
    intro?.end ?? "",
    outro?.start ?? "",
    outro?.end ?? "",
  ]);
}

export function isSkipInRange(interval, position, duration = 0, dismissed = false, lead = 3) {
  const valid = validateSkipInterval(interval, duration);
  if (!valid || dismissed || !Number.isFinite(position) || position < 0) return false;
  return position >= Math.max(0, valid.start - lead) && position < valid.end;
}

/**
 * Decide what a skip press should do after the native player had a chance
 * to honour the seek. The button must only be dismissed once the REAL
 * position reached the segment end; a seek the player ignored (duration not
 * ready yet, HLS pipeline rebuilding, ...) is retried, and after the retry
 * budget the optimistic position is rolled back so the button reappears
 * instead of vanishing without advancing.
 */
/**
 * Returns true when native playback has unmistakably landed in the post-skip
 * keyframe window (covering 6-10s HLS segment boundaries on Android TV) so we
 * confirm and dismiss instead of re-seeking or snapping back to startPosition.
 */
export function isSkipKeyframeLanded({
  rawPosition,
  startPosition,
  end,
  duration = 0,
} = {}) {
  const pos = readFiniteNumber(rawPosition);
  const target = readFiniteNumber(end);
  if (pos === undefined || target === undefined || target <= 0) return false;
  if (pos >= target - 1.5) return true;
  if (Number.isFinite(duration) && duration > 0 && pos >= duration - 0.5) return true;
  const origin = readFiniteNumber(startPosition);
  if (origin === undefined) return false;
  const span = target - origin;
  if (span <= 10) return false;
  const maxKeyframeLead = span >= 25 ? 12 : 6;
  const minForwardJump = Math.max(8, span * 0.55);
  return pos >= target - maxKeyframeLead && pos >= origin + minForwardJump;
}

export function decideSkipConfirmation({
  rawPosition,
  end,
  duration = 0,
  attempt = 0,
  maxAttempts = 3,
  isSeeking = false,
  startPosition,
} = {}) {
  const pos = readFiniteNumber(rawPosition);
  const target = readFiniteNumber(end);
  if (target === undefined || target <= 0) return "restore";
  if (pos !== undefined && pos >= target - 1.5) return "confirmed";
  if (
    pos !== undefined
    && Number.isFinite(duration)
    && duration > 0
    && pos >= duration - 0.5
  ) return "confirmed";
  // Keyframe-aligned HLS/MP4 seeks (6-10s TS segments on TV/mobile) often
  // settle on an I-frame up to ~12s before `end`. Once playback has clearly
  // jumped forward from `startPosition` into that post-intro keyframe window,
  // confirm immediately instead of re-seeking or rolling back to startPosition.
  if (isSkipKeyframeLanded({ rawPosition: pos, startPosition, end: target, duration })) {
    return "confirmed";
  }
  if (attempt < maxAttempts) {
    return isSeeking ? "wait" : "retry";
  }
  return "restore";
}

/** A repeated OK (native key bridge + Pressable onPress) is one press. */
export function isDuplicateSkipPress(last, next, windowMs = 900) {
  if (!last || !next) return false;
  return last.key === next.key
    && last.segment === next.segment
    && Math.abs(last.end - next.end) < 0.01
    && next.at - last.at >= 0
    && next.at - last.at < windowMs;
}

/**
 * With the chrome hidden the skip pill is the only visible action, so a
 * remote OK must skip even if native focus was lost to the (now
 * non-focusable) reveal target. With the chrome visible OK belongs to
 * whichever control actually holds focus: when that control IS the skip
 * pill, the explicit remote path must still fire, because on TV the
 * native key bridge can deliver OK to JS while the Pressable onPress
 * never arrives, leaving the pill pressed-looking but unmoved. A
 * duplicate onPress is deduped in performSkip.
 */
export function shouldRemoteOkSkip({
  showControls,
  inSkipRange,
  isSelect,
  skipFocused,
  otherControlFocused,
  progressFocused,
  userNavigated,
  menuOpen,
} = {}) {
  /* The native TV bridge consumes OK (performClick on the focused view
     never reaches JS onPress), so this handler is the only path. When the
     chrome is visible but focus tracking was lost (no known control holds
     native focus) OK would otherwise do nothing at all while the skip
     pill is the preferred-focus target in range: skip then too.
     The progress bar is the default focus when controls appear at the
     start of an episode; it is not a deliberate choice, so it must not
     veto the skip (that veto is exactly why OK on the intro pill did
     nothing). Only a control the viewer deliberately navigated to with
     the arrows since entering the range, or an open menu/panel, keeps OK. */
  if (!isSelect || !inSkipRange || menuOpen) return false;
  if (!showControls || skipFocused) return true;
  if (!otherControlFocused) return true;
  return Boolean(progressFocused && !userNavigated);
}

/**
 * Clamp a skip interval end time against known media duration BEFORE calling
 * applySeek/seekSilent so Outro skips (whose AniSkip end often exceeds video
 * duration by 0.5-3s) match the exact target clamped by applySeek and never
 * trigger the activeSkipRef/pendingSeek mismatch cancellation.
 */
export function computeEffectiveSkipTarget(interval, duration) {
  if (!interval || !Number.isFinite(interval.end) || interval.end <= 0) return 0;
  const dur = Number(duration);
  const start = Number.isFinite(interval.start) && interval.start >= 0 ? interval.start : 0;
  if (Number.isFinite(dur) && dur > 2) {
    const maxSafe = Math.max(0, dur - 0.5);
    if (interval.end > maxSafe) {
      return Math.max(Math.min(start + 1, maxSafe), maxSafe);
    }
  }
  return interval.end;
}
