/**
 * playerCrashGuardLogic — pure guards for the Pad6 native-crash mitigation.
 *
 * Context: a tablet crashed natively during KW playback with a human Arabic
 * OpenSubtitles track. The likely compounding factors were (1) that Arabic
 * track being misclassified as English and sent through machine translation
 * while subtitle-tracks fetched a second track concurrently, (2) a scale
 * transform around the TextureView plus a deep 45s forward buffer on a
 * large tablet surface, and (3) an alternative source arriving at the same
 * srcIdx never reaching player.replace(). These helpers keep each decision
 * testable without React Native.
 */

/** A normal episode has well under 2,000 cues; cap pathological files. */
export const MAX_SUBTITLE_CUES = 4000;
export const MAX_SUBTITLE_CUE_TEXT_CHARS = 500;
export const TABLET_FORWARD_BUFFER_SECONDS = 20;
export const DEFAULT_FORWARD_BUFFER_SECONDS = 45;

/**
 * Human Arabic subtitles are served from dl.opensubtitles.org (see
 * openSubtitlesClient). Such a URL is already Arabic: it must be fetched
 * directly and never wrapped in translate-vtt, even when the playback
 * source itself is not flagged isArabic (e.g. KW).
 */
export function isOpenSubtitlesDirectUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "dl.opensubtitles.org" || host.endsWith(".dl.opensubtitles.org");
  } catch {
    return false;
  }
}

/** Extract the inner URL from our translate-vtt / proxy-text wrappers. */
export function unwrapSubtitleProxyUrl(rawUrl) {
  const raw = String(rawUrl || "");
  if (!raw.includes("translate-vtt") && !raw.includes("proxy-text")) return raw;
  try {
    const query = raw.split("?")[1] || "";
    const inner = new URLSearchParams(query).get("url");
    if (!inner) return raw;
    if (/^https?:\/\//i.test(inner) || inner.startsWith("file://")) return inner;
    try {
      const decoded = decodeURIComponent(inner);
      return /^https?:\/\//i.test(decoded) ? decoded : inner;
    } catch {
      return inner;
    }
  } catch {
    return raw;
  }
}

/**
 * Decide which subtitle URL to fetch. Preserves prior behaviour except that
 * an OpenSubtitles (human Arabic) track — direct or wrapped — is always
 * fetched as-is instead of being machine-translated from "English".
 */
export function resolveSubtitleFetchUrl({ rawUrl, isArabic, subLang, baseUrl } = {}) {
  const raw = String(rawUrl || "");
  const alreadyTranslated = raw.includes("translate-vtt");
  const innerUrl = unwrapSubtitleProxyUrl(raw);
  const isDirectArabic = isOpenSubtitlesDirectUrl(innerUrl);
  let url;
  if (isDirectArabic) {
    url = innerUrl;
  } else if (subLang === "en") {
    url = innerUrl;
  } else if (isArabic || alreadyTranslated) {
    url = raw;
  } else {
    url = baseUrl
      ? `${baseUrl}/api/anime/translate-vtt?url=${encodeURIComponent(raw)}&from=en&to=ar`
      : raw;
  }
  return { url, innerUrl, isDirectArabic, alreadyTranslated };
}

/**
 * subtitle-tracks is a fallback for sources with no subtitle of their own.
 * It must not run concurrently with a source subtitleUrl (two cue sets
 * racing into the same state), nor when the source explicitly does not
 * want smart subtitles. wantsSmartSub === undefined keeps legacy behaviour
 * for screens that never set the flag.
 */
export function shouldFetchSubtitleTracks({
  subtitleUrl,
  wantsSmartSub,
  subtitlesDisabled,
  hasPropCues,
  anilistId,
  episode,
} = {}) {
  if (subtitlesDisabled) return false;
  if (subtitleUrl) return false;
  if (wantsSmartSub === false) return false;
  if (hasPropCues) return false;
  if (!anilistId || !episode) return false;
  return true;
}

/** Bound cue count and per-cue text so a huge track cannot pressure memory. */
export function capSubtitleCues(cues, maxCues = MAX_SUBTITLE_CUES) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const limit = Number.isFinite(maxCues) && maxCues > 0 ? Math.floor(maxCues) : MAX_SUBTITLE_CUES;
  return cues.slice(0, limit).map((cue) => {
    const text = String(cue?.text || "");
    return text.length > MAX_SUBTITLE_CUE_TEXT_CHARS
      ? { ...cue, text: text.slice(0, MAX_SUBTITLE_CUE_TEXT_CHARS) }
      : cue;
  });
}

/**
 * Tablets render a much larger surface than phones; a 45s forward buffer
 * at tablet bitrates is heavy native memory. 20s still rides out dips.
 * TV keeps the deep buffer (mains-powered, proven) and phones are unchanged.
 */
export function resolveForwardBufferSeconds({ isTablet, tvMode } = {}) {
  return isTablet && !tvMode
    ? TABLET_FORWARD_BUFFER_SECONDS
    : DEFAULT_FORWARD_BUFFER_SECONDS;
}

/**
 * A forward-buffer duration alone is unbounded memory at high bitrates:
 * 45s of a 20Mbps source is ~112MB of native buffer, which can kill the
 * process silently on low-RAM phones (Galaxy A51 class: play, stall,
 * auto-switch, repeat, exit with no JS crash report). Cap bytes as well;
 * ordinary anime bitrates never reach the cap, so healthy devices keep
 * the same deep time buffer.
 */
export const MAX_BUFFER_BYTES_PHONE = 48 * 1024 * 1024;
export const MAX_BUFFER_BYTES_TABLET = 40 * 1024 * 1024;
export const MAX_BUFFER_BYTES_TV = 96 * 1024 * 1024;

export function resolveMaxBufferBytes({ isTablet, tvMode } = {}) {
  if (tvMode) return MAX_BUFFER_BYTES_TV;
  return isTablet ? MAX_BUFFER_BYTES_TABLET : MAX_BUFFER_BYTES_PHONE;
}

/**
 * Auto source-switching is a rescue, not a loop. Each switch tears down
 * and recreates native decoding/buffering; on a weak device a
 * stall -> switch -> brief play -> stall cycle can repeat until the
 * process dies. Allow a few rescues per window, then stop at the
 * server picker instead of replacing again. Brief readyToPlay must not
 * reset this budget.
 */
export const MAX_AUTO_SOURCE_SWITCHES = 4;
export const AUTO_SOURCE_SWITCH_WINDOW_MS = 180_000;

export function shouldAllowAutoSourceSwitch({
  switchTimestamps,
  nowMs,
  maxSwitches = MAX_AUTO_SOURCE_SWITCHES,
  windowMs = AUTO_SOURCE_SWITCH_WINDOW_MS,
} = {}) {
  const now = Number(nowMs);
  if (!Number.isFinite(now) || !Array.isArray(switchTimestamps)) return true;
  const recent = switchTimestamps.filter(
    (t) => Number.isFinite(t) && now - t >= 0 && now - t <= windowMs,
  );
  return recent.length < maxSwitches;
}

/**
 * Source identity for the serialized player.replace() effect. Index alone
 * is not identity: an alternative candidate can replace the source at the
 * same srcIdx (watch.tsx keeps a single-element playerSources array), and
 * the native player must still receive replace() for the new URL. A mere
 * array-identity change with the same index/nonce/URL must not re-replace.
 */
export function shouldReplaceNativeSource({
  nativeIndex,
  sourceIndex,
  nativeNonce,
  sourceNonce,
  nativeUrl,
  sourceUrl,
} = {}) {
  if (nativeIndex !== sourceIndex) return true;
  if (nativeNonce !== sourceNonce) return true;
  return String(sourceUrl || "") !== String(nativeUrl || "");
}

/**
 * Once-per-source gate for player-error logging. Mutates the caller's Set;
 * clears it if it ever grows past a sane per-session bound.
 */
export function shouldLogPlayerErrorOnce(seenKeys, key) {
  const cleanKey = String(key || "");
  if (!cleanKey || !seenKeys || typeof seenKeys.has !== "function") return false;
  if (seenKeys.has(cleanKey)) return false;
  if (seenKeys.size >= 64) seenKeys.clear();
  seenKeys.add(cleanKey);
  return true;
}

/**
 * Choose VideoView surfaceType on Android.
 * Android tablets (e.g. Xiaomi Pad 6 2880x1800) and Android TV boxes benefit
 * from SurfaceView rendered directly via Hardware Composer (HWC). On TV,
 * pressing Volume Up/Down raises the translucent SystemUI volume overlay,
 * which forces HWUI to recomposite a fullscreen TextureView every frame and
 * causes a brief visible freeze; SurfaceView avoids that stall completely
 * (and TV is permanently locked to landscape so bounds never rotate).
 * Phones keep TextureView (capture-friendly).
 */
export function resolvePlayerSurfaceType({ platformOS, isTablet, tvMode } = {}) {
  if (platformOS !== "android") return undefined;
  return isTablet || tvMode ? "surfaceView" : "textureView";
}

/**
 * Defer VideoView mount + first player.replace() while an Android non-TV device
 * is actively rotating from portrait into landscape on launch. Binding a native
 * MediaCodec Surface mid-configuration-change triggers instant native aborts on
 * Qualcomm/HyperOS tablets. Once settled, never reset back to false so manual
 * portrait toggles inside the player keep the surface mounted.
 */
export function shouldDeferPlayerSurfaceMount({
  platformOS,
  tvMode,
  winWidth,
  winHeight,
  settled,
} = {}) {
  if (settled) return false;
  if (platformOS !== "android" || tvMode) return false;
  const w = Number(winWidth) || 0;
  const h = Number(winHeight) || 0;
  return w > 0 && h > 0 && h > w;
}

/**
 * VideoModule.kt mutates DefaultLoadControl bufferOptions synchronously on the
 * Expo module thread without synchronizing against ExoPlayer's mainQueue/Loader
 * thread. Applying bufferOptions is only safe before the very first replace()
 * while the idle player has zero active loadingStates.
 */
export function shouldApplyBufferOptionsBeforeReplace({
  platformOS,
  hasLoadedOnce,
} = {}) {
  return !(platformOS === "android" && Boolean(hasLoadedOnce));
}


/**
 * Pad 6 black-screen watchdog decision (pure).
 * Symptom: NovaMedia3 (TextureView) on a large tablet plays audio/subtitles
 * and position advances, but the picture stays black and Media3 never reports
 * a duration (UI shows 0:51 / 0:00). First recreate the surface once via a
 * same-source force reload; if the same signature persists, escalate to the
 * isolated player, whose PlayerView uses the default SurfaceView instead of
 * TextureView. Phones/TV and healthy streams (duration known) never trigger.
 */
export function resolveTabletBlackScreenAction({
  platformOS, engine, isTablet, tvMode, playing, position, duration,
  sustainedChecks, attempts, isolatedAvailable,
  intentToPlay, postRemountStalledMs, positionAdvancedSinceRemount,
} = {}) {
  if (platformOS !== "android" || engine !== "nova-media3") return "none";
  if (!isTablet || tvMode) return "none";
  const tried = Number(attempts) || 0;
  /*
   * Phase B (Pad 6, 2026-12-19 evening): the remount itself made Media3
   * report a duration (24:02) while the picture stayed black and the
   * position froze at 4:23 with the player showing "paused". The old
   * guard reset its attempts as soon as a duration appeared, so it never
   * escalated. After a remount, a frozen position for 10s while the user
   * still intends to play is therefore treated as the same black-screen
   * failure, regardless of duration/playing flags: escalate to the
   * isolated SurfaceView player, or to the next server when the isolated
   * native module is absent from this APK.
   */
  if (
    tried >= 1 && tried < 2 && intentToPlay
    && Number(postRemountStalledMs) >= 10_000
    && !positionAdvancedSinceRemount
  ) {
    return isolatedAvailable ? "open-isolated" : "switch-source";
  }
  if (!playing) return "none";
  if (!(Number(position) >= 8) || Number(duration) > 0) return "none";
  if (!(Number(sustainedChecks) >= 3)) return "none";
  if (tried < 1) return "remount-surface";
  if (tried < 2) return isolatedAvailable ? "open-isolated" : "switch-source";
  return "none";
}

/**
 * Large Android tablets (Pad 6 class, shortest side >= 700dp) render
 * NovaMedia3 through a TextureView that can stay black while audio,
 * subtitles, position and duration all advance normally (2026-12-19
 * 21:50, Promised Neverland ep2 2:21/22:50) — a signature no JS
 * watchdog can distinguish from healthy playback. Route those devices
 * to the isolated player from the start: its PlayerView uses the
 * default SurfaceView, and a native fault there cannot close the app.
 * Smaller tablets, phones and TV keep the in-process player; when the
 * isolated module is absent from the APK this returns false and the
 * existing watchdog/server fallback remains the only path (APK update
 * then required for a SurfaceView picture).
 */
export function shouldPreferIsolatedTabletPlayer({
  platformOS, isTablet, tvMode, hasLocalSource, isolatedAvailable,
  winWidth, winHeight,
} = {}) {
  if (platformOS !== "android" || !isTablet || tvMode) return false;
  if (hasLocalSource || !isolatedAvailable) return false;
  const shortest = Math.min(Number(winWidth) || 0, Number(winHeight) || 0);
  return shortest >= 700;
}

/**
 * Samsung Galaxy Note 10 / Note 10+ (2026-12-20 report: Black Clover
 * S2E12, position advancing 10:41/23:50, picture black). Same
 * TextureView failure as Pad 6, so route known Note 10 model codes
 * (SM-N970/N971/N975/N976) to the isolated SurfaceView player from
 * the start. Note 10 Lite (SM-N770) is different hardware and is
 * deliberately not matched; the in-player "black screen?" button
 * covers any other model that shows the symptom.
 */
export function isGalaxyNote10Model(model) {
  const m = String(model || "").trim();
  if (!m) return false;
  if (/galaxy\s*note\s*10\s*lite/i.test(m)) return false;
  return /(?:^|[^a-z0-9])sm-n(?:970|971|975|976)[a-z0-9]*(?:[^a-z0-9]|$)/i.test(m)
    || /galaxy\s*note\s*10\+?(?:[^a-z0-9]|$)/i.test(m);
}

/**
 * BLACK-SCREEN SPECIAL BUILD ONLY (branch black-screen-special).
 * This APK is handed manually to a user whose picture stays black, so
 * every Android phone/tablet playback uses the SAME in-process
 * RiftPlayer design/buttons/features backed by SurfaceView. TV keeps
 * the stock surface. This branch must never merge into main as-is:
 * main/OTA keep the pre-button logic for healthy devices.
 */
export function isBlackScreenSurfaceDevice({
  platformOS, tvMode,
} = {}) {
  return platformOS === "android" && !tvMode;
}

export function resolveBlackScreenSurfaceRoute({
  affected, surfaceViewSupported, isolatedAvailable,
} = {}) {
  if (!affected) return "in-process";
  if (surfaceViewSupported) return "in-process-surface";
  if (isolatedAvailable) return "isolated";
  return "in-process";
}

export function shouldPreferIsolatedNote10Player({
  platformOS, tvMode, hasLocalSource, isolatedAvailable, model,
} = {}) {
  if (platformOS !== "android" || tvMode) return false;
  if (hasLocalSource || !isolatedAvailable) return false;
  return isGalaxyNote10Model(model);
}

export const PLAYER_LAUNCH_CRASH_TTL_MS = 10 * 60 * 1000;
export const PLAYER_ISOLATED_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000;

export function hasLocalPlaybackSource(sources) {
  if (!Array.isArray(sources)) return false;
  return sources.some((src) => {
    const raw = String(src?.url || "").trim().toLowerCase();
    return raw.startsWith("file://") || raw.startsWith("content://");
  });
}

/**
 * Select the backing native player engine for RiftPlayer.
 * expo-video 3.0.16 on Android hardcodes forceEnableMediaCodecAsynchronousQueueing(),
 * attaches PictureInPictureHelperFragment + setPictureInPictureParams on every layout,
 * and calls runBlocking() synchronously on currentTime/bufferedPosition getters — which
 * triggers immediate native crashes on Qualcomm/HyperOS tablets (e.g. Xiaomi Pad 6,
 * both fullscreen and narrow HyperOS Freeform windows).
 *
 * NovaMedia3View (already compiled inside the APK) renders via TextureView + clean
 * DefaultRenderersFactory without PiP fragment/rect mutations or runBlocking getters,
 * while local file:// / content:// playback stays on expo-video since NovaMedia3's
 * OkHttpDataSource only handles http/https.
 */
export function resolvePlayerEngine({
  platformOS,
  hasLocalSource,
  novaMedia3Available,
  forceExpoVideo,
} = {}) {
  if (forceExpoVideo) return "expo-video";
  if (platformOS !== "android") return "expo-video";
  if (hasLocalSource) return "expo-video";
  if (!novaMedia3Available) return "expo-video";
  return "nova-media3";
}

export function isNovaMedia3HlsUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return false;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {}
  const lower = decoded.toLowerCase();
  const path = lower.split("?")[0].split("#")[0];
  return (
    path.endsWith(".m3u8") ||
    path.endsWith(".m3u") ||
    lower.includes("/api/anime/hls-proxy") ||
    lower.includes("/proxy/hls") ||
    /\/(?:hls|playlist)(?:\/|\?|$)/.test(lower) ||
    lower.includes("format=m3u8")
  );
}

/**
 * NovaMediaSourceFactory detects HLS from the URL string. When a CDN serves
 * an HLS playlist from an extensionless URL (marked isHls/contentType="hls"),
 * append #format=m3u8 so NovaMediaSourceFactory selects HlsMediaSource while
 * OkHttp still sends the exact signed URL without altering path/query params.
 */
export function toNovaMedia3Url(url, isHls = false) {
  const raw = String(url || "").trim();
  if (!raw || !isHls || isNovaMedia3HlsUrl(raw)) return raw;
  const hashIdx = raw.indexOf("#");
  if (hashIdx === -1) return raw + "#format=m3u8";
  const fragment = raw.slice(hashIdx + 1);
  if (!fragment) return raw + "format=m3u8";
  return raw + "&format=m3u8";
}

/**
 * Pure state machine for the native-launch crash breadcrumb.
 * If the previous Android in-process launch died natively before reaching
 * readyToPlay or clean unmount, escalate to isolated (:player) fallback so
 * the main app never stays stuck in a native crash loop.
 */
export function evaluateLaunchGuardOnEnter(
  record,
  { nowMs = Date.now(), crashTtlMs = PLAYER_LAUNCH_CRASH_TTL_MS, isolatedTtlMs = PLAYER_ISOLATED_FALLBACK_TTL_MS } = {},
) {
  if (!record || typeof record !== "object") {
    return { crashCount: 0, shouldUseIsolated: false, detectedCrash: false };
  }
  const prevCrashes = Number.isFinite(Number(record.crashCount)) ? Math.max(0, Number(record.crashCount)) : 0;
  const isolatedAt = Number(record.isolatedAt) || 0;
  const isolatedActive = Boolean(record.isolatedFallback) && isolatedAt > 0 && nowMs - isolatedAt < isolatedTtlMs;
  const startedAt = Number(record.startedAt) || 0;
  const wasUnfinishedLaunch =
    record.status === "launching" && startedAt > 0 && nowMs - startedAt < crashTtlMs;

  if (wasUnfinishedLaunch) {
    const nextCrashCount = prevCrashes + 1;
    return {
      crashCount: nextCrashCount,
      shouldUseIsolated: nextCrashCount >= 1,
      detectedCrash: true,
    };
  }
  return {
    crashCount: isolatedActive ? prevCrashes : 0,
    shouldUseIsolated: isolatedActive,
    detectedCrash: false,
  };
}
