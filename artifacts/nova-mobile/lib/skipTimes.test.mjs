import assert from "node:assert/strict";
import test from "node:test";
import * as skipTimes from "./skipTimes.mjs";
import {
  buildSkipScopeKey,
  isSkipInRange,
  parseAniSkipTimes,
  resolveSkipTimes,
  validateSkipInterval,
  computeEffectiveSkipTarget,
} from "./skipTimes.mjs";

test("case 1: uses independent intro and outro timings together", () => {
  const intro = { start: 82, end: 113 };
  const outro = { start: 1320, end: 1410 };
  assert.deepEqual(
    resolveSkipTimes({ sourceIntroProp: intro, fetchedOutro: outro }),
    { intro, outro },
  );
});

test("case 2: supports intro timing without outro timing", () => {
  const intro = { start: 82, end: 113 };
  assert.deepEqual(resolveSkipTimes({ sourceIntroProp: intro }), { intro, outro: null });
});

test("case 3: supports outro timing without intro timing", () => {
  const outro = { start: 1320, end: 1410 };
  assert.deepEqual(resolveSkipTimes({ sourceOutro: outro }), { intro: null, outro });
});

test("case 4: shows no skip button when neither timing exists", () => {
  assert.deepEqual(resolveSkipTimes({}), { intro: null, outro: null });
  assert.equal(isSkipInRange(null, 90, 1_400), false);
});

test("case 5: consecutive episodes keep their own timings and fetch scope", () => {
  const ep1 = { start: 80, end: 110 };
  const ep2 = { start: 92, end: 123 };
  assert.notDeepEqual(
    resolveSkipTimes({ fetchedIntro: ep1 }),
    resolveSkipTimes({ fetchedIntro: ep2 }),
  );
  assert.notEqual(
    buildSkipScopeKey({ anilistId: 10, episode: 1 }),
    buildSkipScopeKey({ anilistId: 10, episode: 2 }),
  );
});

test("case 6: changing anime creates a separate timing scope", () => {
  assert.notEqual(
    buildSkipScopeKey({ anilistId: 10, episode: 1 }),
    buildSkipScopeKey({ anilistId: 11, episode: 1 }),
  );
});

test("case 7: changing source for the same episode resets its scope", () => {
  assert.notEqual(
    buildSkipScopeKey({
      anilistId: 10,
      episode: 1,
      sourceSite: "source-a",
      sourceUrl: "https://cdn.test/episode.mp4",
    }),
    buildSkipScopeKey({
      anilistId: 10,
      episode: 1,
      sourceSite: "source-b",
      sourceUrl: "https://cdn.test/episode.m3u8",
    }),
  );
});

test("case 8: HLS timings work without changing source playback type", () => {
  const sourceUrl = "https://cdn.test/master.m3u8";
  const timing = { start: 82, end: 113 };
  assert.equal(/\.m3u8(?:[?#]|$)/i.test(sourceUrl), true);
  assert.deepEqual(resolveSkipTimes({ sourceIntro: timing }), { intro: timing, outro: null });
});

test("case 9: MP4 timings work without changing source playback type", () => {
  const sourceUrl = "https://cdn.test/episode.mp4";
  const timing = { start: 82, end: 113 };
  assert.equal(/\.mp4(?:[?#]|$)/i.test(sourceUrl), true);
  assert.deepEqual(resolveSkipTimes({ sourceIntro: timing }), { intro: timing, outro: null });
});

test("case 10: start from the beginning reveals the opening skip at its lead window", () => {
  const intro = { start: 30, end: 60 };
  assert.equal(isSkipInRange(intro, 0, 1_400), false);
  assert.equal(isSkipInRange(intro, 27, 1_400), true);
});

test("case 11: resuming inside the opening reveals its skip button", () => {
  const intro = { start: 30, end: 60 };
  assert.equal(isSkipInRange(intro, 42, 1_400), true);
});

test("case 12: forward and backward seeking uses the current playback position", () => {
  const outro = { start: 1_320, end: 1_380 };
  assert.equal(isSkipInRange(outro, 900, 1_400), false);
  assert.equal(isSkipInRange(outro, 1_350, 1_400), true);
  assert.equal(isSkipInRange(outro, 1_000, 1_400), false);
});

test("validates AniSkip partial responses without relying on found", () => {
  const intro = { start: 82, end: 113 };
  const outro = { start: 1320, end: 1410 };
  assert.deepEqual(
    resolveSkipTimes({ sourceIntro: intro, fetchedOutro: outro }),
    { intro, outro },
  );
  assert.deepEqual(
    resolveSkipTimes({ sourceOutro: outro, fetchedIntro: intro }),
    { intro, outro },
  );
});

test("source and explicit prop timings take priority per segment", () => {
  const propIntro = { start: 12, end: 28 };
  const sourceIntro = { start: 20, end: 36 };
  const fetchedIntro = { start: 25, end: 40 };
  const sourceOutro = { start: 1_300, end: 1_340 };
  const fetchedOutro = { start: 1_310, end: 1_350 };
  assert.deepEqual(
    resolveSkipTimes({
      sourceIntroProp: propIntro,
      sourceIntro,
      fetchedIntro,
      sourceOutro,
      fetchedOutro,
    }),
    { intro: propIntro, outro: sourceOutro },
  );
});

test("parses partial AniSkip results without relying on found", () => {
  assert.deepEqual(
    parseAniSkipTimes({
      found: true,
      results: [{ skipType: "op", interval: { startTime: 82, endTime: 113 } }],
    }),
    { intro: { start: 82, end: 113 }, outro: null },
  );
  assert.deepEqual(
    parseAniSkipTimes({
      found: true,
      results: [{ skip_type: "ed", timestamps: { start_time: 1320, end_time: 1410 } }],
    }),
    { intro: null, outro: { start: 1320, end: 1410 } },
  );
  assert.deepEqual(
    parseAniSkipTimes({
      found: false,
      results: [
        { type: "opening", interval: { start: 82, end: 113 } },
        { type: "ending", time: { start: 1320, end: 1410 } },
      ],
    }),
    { intro: { start: 82, end: 113 }, outro: { start: 1320, end: 1410 } },
  );
  assert.deepEqual(
    parseAniSkipTimes({ results: [{ type: "intro", start: 82, end: 113 }] }),
    { intro: { start: 82, end: 113 }, outro: null },
  );
  assert.deepEqual(
    parseAniSkipTimes({ results: [{ type: "outro", start: 1320, end: 1410 }] }),
    { intro: null, outro: { start: 1320, end: 1410 } },
  );
});

test("rejects invalid and out-of-duration timing values", () => {
  for (const timing of [
    { start: -1, end: 10 },
    { start: 10, end: 0 },
    { start: 10, end: 9 },
    { start: Number.NaN, end: 15 },
    { start: 10, end: Number.POSITIVE_INFINITY },
    { start: "", end: 15 },
    null,
  ]) {
    assert.equal(validateSkipInterval(timing), undefined);
  }
  assert.equal(validateSkipInterval({ start: 90, end: 110 }, 100), undefined);
  assert.equal(validateSkipInterval({ start: 90, end: 101.1 }, 100), undefined);
  assert.deepEqual(validateSkipInterval({ start: 90, end: 101 }, 100), {
    start: 90,
    end: 101,
  });
  assert.deepEqual(validateSkipInterval({ start: 90, end: 100.5 }, 100), {
    start: 90,
    end: 100.5,
  });
});

test("keeps overlapping skip buttons independent and range-aware", () => {
  const intro = { start: 10, end: 40 };
  const outro = { start: 35, end: 55 };
  assert.equal(isSkipInRange(intro, 0, 60), false);
  assert.equal(isSkipInRange(intro, 8, 60), true);
  assert.equal(isSkipInRange(outro, 34, 60), true);
  assert.equal(isSkipInRange(intro, 20, 60, true), false);
  assert.equal(isSkipInRange(outro, 50, 60), true);
  assert.equal(isSkipInRange(intro, 20, 60), true);
  assert.equal(isSkipInRange(intro, 20, 10), false);
  assert.equal(isSkipInRange(intro, 10, 60), true);
  assert.equal(isSkipInRange(outro, 45, 60), true);
});

test("skip scope changes with anime, episode, or source", () => {
  const base = {
    anilistId: 10,
    episode: 1,
    title: "Series",
    sourceSite: "source-a",
    sourceUrl: "https://example.test/a.mp4",
  };
  assert.notEqual(
    buildSkipScopeKey(base),
    buildSkipScopeKey({ ...base, episode: 2 }),
  );
  assert.notEqual(
    buildSkipScopeKey(base),
    buildSkipScopeKey({ ...base, anilistId: 11 }),
  );
  assert.notEqual(
    buildSkipScopeKey(base),
    buildSkipScopeKey({ ...base, sourceUrl: "https://example.test/b.m3u8" }),
  );
});
function requireSkipHelpers() { return skipTimes; }

test("skip press is only confirmed once the real position reaches the end", () => {
  const { decideSkipConfirmation } = requireSkipHelpers();
  assert.equal(decideSkipConfirmation({ rawPosition: 112, end: 113, duration: 1400, attempt: 1 }), "confirmed");
  assert.equal(decideSkipConfirmation({ rawPosition: 1400, end: 1410, duration: 1400, attempt: 1 }), "confirmed");
  assert.equal(decideSkipConfirmation({ rawPosition: 40, end: 113, duration: 1400, attempt: 1 }), "retry");
  assert.equal(decideSkipConfirmation({ rawPosition: 40, end: 113, duration: 1400, attempt: 3 }), "restore");
  assert.equal(decideSkipConfirmation({ rawPosition: Number.NaN, end: 113, attempt: 1 }), "retry");
});

test("remote OK skips when chrome is hidden or the pill itself is focused", () => {
  const { shouldRemoteOkSkip, isDuplicateSkipPress } = requireSkipHelpers();
  assert.equal(shouldRemoteOkSkip({ showControls: false, inSkipRange: true, isSelect: true }), true);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true }), true);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, otherControlFocused: true }), false);
  // Default progress-bar focus at episode start must not veto the intro skip.
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, otherControlFocused: true, progressFocused: true }), true);
  // But arrows since entering the range are a deliberate choice: OK stays theirs.
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, otherControlFocused: true, progressFocused: true, userNavigated: true }), false);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, otherControlFocused: true, userNavigated: true }), false);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, skipFocused: true, otherControlFocused: true }), true);
  assert.equal(shouldRemoteOkSkip({ showControls: false, inSkipRange: true, isSelect: true, menuOpen: true }), false);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, menuOpen: true }), false);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: true, isSelect: true, skipFocused: true }), true);
  assert.equal(shouldRemoteOkSkip({ showControls: true, inSkipRange: false, isSelect: true, skipFocused: true }), false);
  assert.equal(shouldRemoteOkSkip({ showControls: false, inSkipRange: false, isSelect: true }), false);
  assert.equal(shouldRemoteOkSkip({ showControls: false, inSkipRange: true, isSelect: false }), false);
  const press = { key: "ep1", segment: "intro", end: 113, at: 1000 };
  assert.equal(isDuplicateSkipPress(press, { ...press, at: 1400 }), true);
  assert.equal(isDuplicateSkipPress(press, { ...press, at: 2500 }), false);
  assert.equal(isDuplicateSkipPress(press, { ...press, segment: "outro", at: 1100 }), false);
});

test("skip confirmation waits while seek is in flight and accepts keyframe landing", () => {
  const { decideSkipConfirmation } = requireSkipHelpers();
  assert.equal(
    decideSkipConfirmation({
      rawPosition: 14,
      startPosition: 12,
      end: 100,
      duration: 1400,
      attempt: 1,
      maxAttempts: 6,
      isSeeking: true,
    }),
    "wait",
  );
  // Keyframe landed 4s before end after jumping +84s from startPosition=12
  assert.equal(
    decideSkipConfirmation({
      rawPosition: 96,
      startPosition: 12,
      end: 100,
      duration: 1400,
      attempt: 2,
      maxAttempts: 6,
      isSeeking: false,
    }),
    "confirmed",
  );
  // Pressing skip near the very end does not falsely confirm before reaching target-1.5
  assert.equal(
    decideSkipConfirmation({
      rawPosition: 97,
      startPosition: 96,
      end: 100,
      duration: 1400,
      attempt: 1,
      maxAttempts: 6,
      isSeeking: false,
    }),
    "retry",
  );
  // Exhausted budget still restores even if loading flag stayed sticky
  assert.equal(
    decideSkipConfirmation({
      rawPosition: 14,
      startPosition: 12,
      end: 100,
      duration: 1400,
      attempt: 6,
      maxAttempts: 6,
      isSeeking: true,
    }),
    "restore",
  );
});

test("computeEffectiveSkipTarget clamps Outro end > duration to dur - 0.5 safely", () => {
  assert.equal(computeEffectiveSkipTarget({ start: 1320, end: 1425 }, 1419.5), 1419);
  assert.equal(computeEffectiveSkipTarget({ start: 85, end: 175 }, 1419.5), 175);
  assert.equal(computeEffectiveSkipTarget({ start: 85, end: 175 }, 0), 175);
  assert.equal(computeEffectiveSkipTarget(undefined, 1419.5), 0);
});

test("TV HLS keyframe landing confirms 8-11s early segment boundary without snapping back", () => {
  const { decideSkipConfirmation, isSkipKeyframeLanded } = requireSkipHelpers();
  // Intro 5s -> 95s (90s span); ExoPlayer lands on 86s HLS keyframe -> must confirm even if isSeeking
  assert.equal(
    isSkipKeyframeLanded({ rawPosition: 86, startPosition: 5, end: 95, duration: 1420 }),
    true,
  );
  assert.equal(
    decideSkipConfirmation({
      rawPosition: 86,
      startPosition: 5,
      end: 95,
      duration: 1420,
      attempt: 1,
      maxAttempts: 4,
      isSeeking: true,
    }),
    "confirmed",
  );
  // Real non-movement (still at 6s after pressing at 5s) must NOT falsely confirm
  assert.equal(
    isSkipKeyframeLanded({ rawPosition: 6, startPosition: 5, end: 95, duration: 1420 }),
    false,
  );
});
