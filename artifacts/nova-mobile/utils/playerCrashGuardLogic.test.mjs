import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SUBTITLE_CUES,
  capSubtitleCues,
  isOpenSubtitlesDirectUrl,
  resolveForwardBufferSeconds,
  resolveMaxBufferBytes,
  shouldAllowAutoSourceSwitch,
  MAX_BUFFER_BYTES_PHONE,
  MAX_BUFFER_BYTES_TABLET,
  MAX_BUFFER_BYTES_TV,
  resolvePlayerSurfaceType,
  resolveSubtitleFetchUrl,
  shouldFetchSubtitleTracks,
  shouldLogPlayerErrorOnce,
  shouldApplyBufferOptionsBeforeReplace,
  shouldDeferPlayerSurfaceMount,
  shouldReplaceNativeSource,
  unwrapSubtitleProxyUrl,
} from "./playerCrashGuardLogic.mjs";

const BASE = "https://anime-nova.top";
const OS_URL = "https://dl.opensubtitles.org/en/download/filead/123456";

test("OpenSubtitles human Arabic track is fetched directly, never machine-translated", () => {
  assert.equal(isOpenSubtitlesDirectUrl(OS_URL), true);
  assert.equal(isOpenSubtitlesDirectUrl("https://cdn.example.com/dl.opensubtitles.org/x.srt"), false);
  assert.equal(isOpenSubtitlesDirectUrl("https://evil-dl.opensubtitles.org.evil.com/x"), false);
  assert.equal(isOpenSubtitlesDirectUrl(""), false);

  // KW-style source: not flagged Arabic, Arabic UI language.
  const direct = resolveSubtitleFetchUrl({ rawUrl: OS_URL, isArabic: false, subLang: "ar", baseUrl: BASE });
  assert.equal(direct.url, OS_URL);
  assert.equal(direct.isDirectArabic, true);
  assert.ok(!direct.url.includes("translate-vtt"));

  // Already wrapped in translate-vtt by an earlier layer: unwrap to direct.
  const wrapped = `${BASE}/api/anime/translate-vtt?url=${encodeURIComponent(OS_URL)}&from=en&to=ar`;
  const unwrapped = resolveSubtitleFetchUrl({ rawUrl: wrapped, isArabic: false, subLang: "ar", baseUrl: BASE });
  assert.equal(unwrapped.url, OS_URL);
  assert.equal(unwrapped.innerUrl, OS_URL);

  // Wrapped in proxy-text: also direct.
  const proxied = `${BASE}/api/anime/proxy-text?url=${encodeURIComponent(OS_URL)}&ref=x`;
  assert.equal(resolveSubtitleFetchUrl({ rawUrl: proxied, isArabic: false, subLang: "ar", baseUrl: BASE }).url, OS_URL);
  assert.equal(unwrapSubtitleProxyUrl(OS_URL), OS_URL);
});

test("non-OpenSubtitles subtitle routing is unchanged", () => {
  const en = "https://cdn.example.com/subs/ep1-en.vtt";
  // English track + Arabic UI + non-Arabic source -> machine translation.
  assert.equal(
    resolveSubtitleFetchUrl({ rawUrl: en, isArabic: false, subLang: "ar", baseUrl: BASE }).url,
    `${BASE}/api/anime/translate-vtt?url=${encodeURIComponent(en)}&from=en&to=ar`,
  );
  // Arabic source track -> direct.
  assert.equal(resolveSubtitleFetchUrl({ rawUrl: en, isArabic: true, subLang: "ar", baseUrl: BASE }).url, en);
  // User picked English -> raw inner.
  const wrapped = `${BASE}/api/anime/translate-vtt?url=${encodeURIComponent(en)}&from=en&to=ar`;
  assert.equal(resolveSubtitleFetchUrl({ rawUrl: wrapped, isArabic: false, subLang: "en", baseUrl: BASE }).url, en);
  // proxy-text English still gets translated (proxy-text does not translate).
  const proxied = `${BASE}/api/anime/proxy-text?url=${encodeURIComponent(en)}&ref=x`;
  assert.ok(resolveSubtitleFetchUrl({ rawUrl: proxied, isArabic: false, subLang: "ar", baseUrl: BASE }).url.includes("translate-vtt"));
});

test("subtitle-tracks never runs alongside a source subtitle or without smart-sub consent", () => {
  const ok = { anilistId: 1, episode: 2, wantsSmartSub: true };
  assert.equal(shouldFetchSubtitleTracks(ok), true);
  assert.equal(shouldFetchSubtitleTracks({ ...ok, subtitleUrl: OS_URL }), false);
  assert.equal(shouldFetchSubtitleTracks({ ...ok, wantsSmartSub: false }), false);
  assert.equal(shouldFetchSubtitleTracks({ ...ok, subtitlesDisabled: true }), false);
  assert.equal(shouldFetchSubtitleTracks({ ...ok, hasPropCues: true }), false);
  assert.equal(shouldFetchSubtitleTracks({ ...ok, anilistId: 0 }), false);
  // Legacy screens that never set wantsSmartSub keep the fallback.
  assert.equal(shouldFetchSubtitleTracks({ anilistId: 1, episode: 2 }), true);
});

test("cue cap bounds count and per-cue text", () => {
  const many = Array.from({ length: MAX_SUBTITLE_CUES + 500 }, (_, i) => ({
    start: i, end: i + 1, text: "x".repeat(900),
  }));
  const capped = capSubtitleCues(many);
  assert.equal(capped.length, MAX_SUBTITLE_CUES);
  assert.equal(capped[0].text.length, 500);
  assert.deepEqual(capSubtitleCues([]), []);
  assert.deepEqual(capSubtitleCues(null), []);
  const small = [{ start: 0, end: 1, text: "مرحبا" }];
  assert.deepEqual(capSubtitleCues(small), small);
});

test("tablet gets a lighter forward buffer; phone and TV keep 45s", () => {
  assert.equal(resolveForwardBufferSeconds({ isTablet: true, tvMode: false }), 20);
  assert.equal(resolveForwardBufferSeconds({ isTablet: true, tvMode: true }), 45);
  assert.equal(resolveForwardBufferSeconds({ isTablet: false, tvMode: false }), 45);
  assert.equal(resolveForwardBufferSeconds({}), 45);
});

test("replace guard: same srcIdx with a new URL must replace; identical identity must not", () => {
  const base = { nativeIndex: 0, sourceIndex: 0, nativeNonce: 0, sourceNonce: 0, nativeUrl: "https://a/1.m3u8", sourceUrl: "https://a/1.m3u8" };
  assert.equal(shouldReplaceNativeSource(base), false);
  // Alternative candidate at the same index (the Pad6/KW failure mode).
  assert.equal(shouldReplaceNativeSource({ ...base, sourceUrl: "https://a/2.m3u8" }), true);
  // Sources arriving after an empty mount.
  assert.equal(shouldReplaceNativeSource({ ...base, nativeUrl: "" }), true);
  // Normal index switch and explicit reload nonce.
  assert.equal(shouldReplaceNativeSource({ ...base, sourceIndex: 1 }), true);
  assert.equal(shouldReplaceNativeSource({ ...base, sourceNonce: 1 }), true);
});

test("player error logging is once per source", () => {
  const seen = new Set();
  assert.equal(shouldLogPlayerErrorOnce(seen, "https://a/1.m3u8"), true);
  assert.equal(shouldLogPlayerErrorOnce(seen, "https://a/1.m3u8"), false);
  assert.equal(shouldLogPlayerErrorOnce(seen, "https://a/2.m3u8"), true);
  assert.equal(shouldLogPlayerErrorOnce(seen, ""), false);
});

test("surfaceType selects surfaceView for Android tablets and TV, textureView for phones", () => {
  assert.equal(resolvePlayerSurfaceType({ platformOS: "android", isTablet: true, tvMode: false }), "surfaceView");
  assert.equal(resolvePlayerSurfaceType({ platformOS: "android", isTablet: true, tvMode: true }), "surfaceView");
  assert.equal(resolvePlayerSurfaceType({ platformOS: "android", isTablet: false, tvMode: true }), "surfaceView");
  assert.equal(resolvePlayerSurfaceType({ platformOS: "android", isTablet: false, tvMode: false }), "textureView");
  assert.equal(resolvePlayerSurfaceType({ platformOS: "ios", isTablet: true, tvMode: false }), undefined);
  assert.equal(resolvePlayerSurfaceType({ platformOS: "web", isTablet: false, tvMode: false }), undefined);
});

test("defers VideoView mount only while Android non-TV is still portrait before settle", () => {
  assert.equal(
    shouldDeferPlayerSurfaceMount({ platformOS: "android", tvMode: false, winWidth: 1800, winHeight: 2880, settled: false }),
    true,
  );
  assert.equal(
    shouldDeferPlayerSurfaceMount({ platformOS: "android", tvMode: false, winWidth: 2880, winHeight: 1800, settled: false }),
    false,
  );
  assert.equal(
    shouldDeferPlayerSurfaceMount({ platformOS: "android", tvMode: false, winWidth: 1800, winHeight: 2880, settled: true }),
    false,
  );
  assert.equal(
    shouldDeferPlayerSurfaceMount({ platformOS: "android", tvMode: true, winWidth: 1800, winHeight: 2880, settled: false }),
    false,
  );
  assert.equal(
    shouldDeferPlayerSurfaceMount({ platformOS: "ios", tvMode: false, winWidth: 768, winHeight: 1024, settled: false }),
    false,
  );
});

test("bufferOptions applies before initial replace only on Android", () => {
  assert.equal(shouldApplyBufferOptionsBeforeReplace({ platformOS: "android", hasLoadedOnce: false }), true);
  assert.equal(shouldApplyBufferOptionsBeforeReplace({ platformOS: "android", hasLoadedOnce: true }), false);
  assert.equal(shouldApplyBufferOptionsBeforeReplace({ platformOS: "ios", hasLoadedOnce: true }), true);
});

test("buffer bytes are capped per device class (low-RAM silent-kill guard)", () => {
  assert.equal(resolveMaxBufferBytes({}), MAX_BUFFER_BYTES_PHONE);
  assert.equal(resolveMaxBufferBytes({ isTablet: false, tvMode: false }), MAX_BUFFER_BYTES_PHONE);
  assert.equal(resolveMaxBufferBytes({ isTablet: true, tvMode: false }), MAX_BUFFER_BYTES_TABLET);
  assert.equal(resolveMaxBufferBytes({ isTablet: true, tvMode: true }), MAX_BUFFER_BYTES_TV);
  assert.ok(MAX_BUFFER_BYTES_TABLET < MAX_BUFFER_BYTES_PHONE);
});

test("auto source-switch rescue budget stops the stall/switch loop", () => {
  const now = 1_000_000;
  assert.equal(shouldAllowAutoSourceSwitch({ switchTimestamps: [], nowMs: now }), true);
  assert.equal(shouldAllowAutoSourceSwitch({ switchTimestamps: [now-1000, now-2000, now-3000], nowMs: now }), true);
  // 4 rescues inside the window: next one is refused (picker, not replace)
  assert.equal(shouldAllowAutoSourceSwitch({ switchTimestamps: [now-1000, now-2000, now-3000, now-4000], nowMs: now }), false);
  // old rescues expire
  assert.equal(shouldAllowAutoSourceSwitch({ switchTimestamps: [now-200_000, now-210_000, now-220_000, now-230_000], nowMs: now }), true);
});
