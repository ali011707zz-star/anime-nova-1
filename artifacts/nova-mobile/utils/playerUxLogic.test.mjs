import test from "node:test";
import assert from "node:assert/strict";
import {
  findActiveSubtitleCue,
  resolveStableSubtitleTime,
  resolveDoubleTapSide,
  evaluatePlayerTap,
  resolveTvBackAction,
  isTvProgressBarFocused,
  resolveTvRingSeekDirection,
  resolveTvRootBackExit,
} from "./playerUxLogic.mjs";

test("findActiveSubtitleCue handles overlapping cues without dropping active dialogue", () => {
  const cues = [
    { start: 10.0, end: 14.0, text: "حوار طويل مستمر" },
    { start: 11.0, end: 12.0, text: "لافتة سريعة" },
    { start: 15.0, end: 17.0, text: "سطر تالٍ" },
  ];
  assert.equal(findActiveSubtitleCue(cues, 10.5)?.text, "حوار طويل مستمر");
  assert.equal(findActiveSubtitleCue(cues, 11.5)?.text, "لافتة سريعة");
  // Previously bisectCue returned null at 12.5 because cue[1].end < 12.5!
  assert.equal(findActiveSubtitleCue(cues, 12.5)?.text, "حوار طويل مستمر");
  assert.equal(findActiveSubtitleCue(cues, 14.5), null);
});

test("resolveStableSubtitleTime ignores transient 0/NaN reads while playing past 2s", () => {
  assert.equal(resolveStableSubtitleTime(0, 125.4, true), 125.4);
  assert.equal(resolveStableSubtitleTime(NaN, 125.4, true), 125.4);
  assert.equal(resolveStableSubtitleTime(0, 125.4, false), 0); // user paused/seeked to 0
  assert.equal(resolveStableSubtitleTime(126.0, 125.4, true), 126.0);
});

test("resolveDoubleTapSide respects explicit 50/50 physical half regardless of stale width", () => {
  // Even if stale portrait width 390 would misclassify pageX=260 as R, explicit L wins!
  assert.equal(resolveDoubleTapSide("L", 260, 390), "L");
  assert.equal(resolveDoubleTapSide("R", 120, 390), "R");
  assert.equal(resolveDoubleTapSide(undefined, 420, 844), "L");
  assert.equal(resolveDoubleTapSide(undefined, 422, 844), "R");
});

test("resolveTvBackAction closes menus first, hides TV controls second, exits only when hidden", () => {
  assert.equal(resolveTvBackAction({ tvMode: true, showSubPanel: true, showControls: true }), "close_sub_panel");
  assert.equal(resolveTvBackAction({ tvMode: true, showFitMenu: true, showControls: true }), "close_fit_menu");
  assert.equal(resolveTvBackAction({ tvMode: true, showSpeedMenu: true, showControls: true }), "close_speed_menu");
  assert.equal(resolveTvBackAction({ tvMode: true, showControls: true }), "hide_controls");
  assert.equal(resolveTvBackAction({ tvMode: true, showControls: false }), "exit_player");
  assert.equal(resolveTvBackAction({ tvMode: false, showControls: true }), "exit_player");
});

test("isTvProgressBarFocused detects progress bar via JS focus, native tag, or initial preferred focus", () => {
  assert.equal(isTvProgressBarFocused({ progressFocused: true, progressTag: 10, lastNativeFocusTag: 20 }), true);
  assert.equal(isTvProgressBarFocused({ progressFocused: false, progressTag: 10, lastNativeFocusTag: 10, otherControlTags: [20, 30] }), true);
  assert.equal(isTvProgressBarFocused({ progressFocused: false, progressTag: 10, lastNativeFocusTag: 20, otherControlTags: [20, 30] }), false);
  assert.equal(
    isTvProgressBarFocused({
      progressFocused: false,
      progressTag: 10,
      lastNativeFocusTag: null,
      allowProgressPreferred: true,
      controlsShownAt: 1000,
      lastFocusedOtherAt: 0,
    }),
    true,
  );
  assert.equal(
    isTvProgressBarFocused({
      progressFocused: false,
      progressTag: 10,
      lastNativeFocusTag: null,
      allowProgressPreferred: true,
      controlsShownAt: 1000,
      lastFocusedOtherAt: 1050,
    }),
    false,
  );
});

test("isTvProgressBarFocused recovers when native tag is stale from previous screen and no player button is focused", () => {
  assert.equal(
    isTvProgressBarFocused({
      progressFocused: false,
      progressTag: 840,
      lastNativeFocusTag: 512, // stale tag from picker screen (not in otherControlTags)
      otherControlTags: [801, 802, 803],
      allowProgressPreferred: true,
      controlsShownAt: 2000,
      lastFocusedOtherAt: 1500,
    }),
    true,
  );
  assert.equal(
    isTvProgressBarFocused({
      progressFocused: false,
      progressTag: 840,
      lastNativeFocusTag: 802, // actual player button focused
      otherControlTags: [801, 802, 803],
      allowProgressPreferred: true,
      controlsShownAt: 2000,
      lastFocusedOtherAt: 1500,
    }),
    false,
  );
});

test("resolveTvRingSeekDirection supports infinite wrap-around seeking in both directions with zero entry seek", () => {
  assert.equal(resolveTvRingSeekDirection(null, 1, 3), 0);
  assert.equal(resolveTvRingSeekDirection(1, 1, 3), 0);
  // Forward ring: 0 -> 1 -> 2 -> 0
  assert.equal(resolveTvRingSeekDirection(0, 1, 3), 1);
  assert.equal(resolveTvRingSeekDirection(1, 2, 3), 1);
  assert.equal(resolveTvRingSeekDirection(2, 0, 3), 1);
  // Rewind ring: 0 -> 2 -> 1 -> 0
  assert.equal(resolveTvRingSeekDirection(0, 2, 3), -1);
  assert.equal(resolveTvRingSeekDirection(2, 1, 3), -1);
  assert.equal(resolveTvRingSeekDirection(1, 0, 3), -1);
});

test("resolveTvRootBackExit requires double Back within window on main TV home screen", () => {
  assert.equal(resolveTvRootBackExit({ isAppRoot: false, now: 1000, lastBackAt: 0 }), "navigate_back");
  assert.equal(resolveTvRootBackExit({ isAppRoot: true, now: 1000, lastBackAt: 0, windowMs: 2500 }), "show_exit_hint");
  assert.equal(resolveTvRootBackExit({ isAppRoot: true, now: 2800, lastBackAt: 1000, windowMs: 2500 }), "exit_app");
  assert.equal(resolveTvRootBackExit({ isAppRoot: true, now: 4000, lastBackAt: 1000, windowMs: 2500 }), "show_exit_hint");
});

test("resolveDoubleTapSide accounts for containerLeft physical coordinates cleanly", () => {
  assert.equal(resolveDoubleTapSide(undefined, 250, 800, 100), "L"); // 150 < 400
  assert.equal(resolveDoubleTapSide(undefined, 550, 800, 100), "R"); // 450 >= 400
});

test("evaluatePlayerTap triggers double-tap reliably within human cadence and chains rapid 3rd taps", () => {
  const tap1 = evaluatePlayerTap({ now: 1000, side: "R", lastTap: null, lastDoubleTap: null });
  assert.equal(tap1.action, "schedule_single_tap");

  // 220ms later (previously failed when 145ms timer cleared lastTap!)
  const tap2 = evaluatePlayerTap({
    now: 1220,
    side: "R",
    lastTap: tap1.nextLastTap,
    lastDoubleTap: tap1.nextLastDoubleTap,
  });
  assert.equal(tap2.action, "double_tap");
  assert.equal(tap2.chainCount, 1);

  // Rapid 3rd tap chains +20s immediately without needing another double tap
  const tap3 = evaluatePlayerTap({
    now: 1500,
    side: "R",
    lastTap: tap2.nextLastTap,
    lastDoubleTap: tap2.nextLastDoubleTap,
  });
  assert.equal(tap3.action, "double_tap");
  assert.equal(tap3.chainCount, 2);

  // Tapping opposite side resets cleanly to schedule_single_tap
  const opposite = evaluatePlayerTap({
    now: 1650,
    side: "L",
    lastTap: tap3.nextLastTap,
    lastDoubleTap: tap3.nextLastDoubleTap,
  });
  assert.equal(opposite.action, "schedule_single_tap");
  assert.equal(opposite.side, "L");
});

import {
  computeTvSeekStep,
  shouldAcceptTvSeekEvent,
  getTvSeekCommitDelayMs,
} from "./playerUxLogic.mjs";

test("computeTvSeekStep keeps exact 10s step for taps/short holds and ramps gently without runaway overshoot", () => {
  assert.equal(computeTvSeekStep({ baseStep: 10, streakSteps: 0 }), 10);
  assert.equal(computeTvSeekStep({ baseStep: 10, streakSteps: 5 }), 10);
  assert.equal(computeTvSeekStep({ baseStep: 10, streakSteps: 8 }), 15);
  assert.equal(computeTvSeekStep({ baseStep: 10, streakSteps: 18 }), 20);
  assert.equal(computeTvSeekStep({ baseStep: 10, streakSteps: 50 }), 20);
});

test("shouldAcceptTvSeekEvent drops cross-source duplicates and throttles rapid holds smoothly", () => {
  // First event accepted
  assert.equal(
    shouldAcceptTvSeekEvent({
      now: 1000,
      lastEventAt: 0,
      source: "native",
      direction: 1,
      repeatCount: 0,
    }),
    true,
  );
  // Duplicate from onKeyDown 20ms later dropped
  assert.equal(
    shouldAcceptTvSeekEvent({
      now: 1020,
      lastEventAt: 1000,
      lastEventSource: "native",
      source: "keydown",
      direction: 1,
      lastDirection: 1,
      repeatCount: 0,
    }),
    false,
  );
  // Rapid hold repeat too fast (90ms < 145ms) dropped
  assert.equal(
    shouldAcceptTvSeekEvent({
      now: 1090,
      lastEventAt: 1000,
      lastEventSource: "native",
      source: "native",
      direction: 1,
      lastDirection: 1,
      repeatCount: 2,
    }),
    false,
  );
  // Rapid hold repeat after 150ms accepted
  assert.equal(
    shouldAcceptTvSeekEvent({
      now: 1150,
      lastEventAt: 1000,
      lastEventSource: "native",
      source: "native",
      direction: 1,
      lastDirection: 1,
      repeatCount: 2,
    }),
    true,
  );
  // Immediate direction reversal accepted cleanly
  assert.equal(
    shouldAcceptTvSeekEvent({
      now: 1180,
      lastEventAt: 1150,
      lastEventSource: "native",
      source: "native",
      direction: -1,
      lastDirection: 1,
      repeatCount: 0,
    }),
    true,
  );
});

test("getTvSeekCommitDelayMs commits immediately on key-up and avoids mid-hold stalls during initial repeat gap", () => {
  assert.equal(getTvSeekCommitDelayMs({ hasKeyUpEvent: true, isKeyHeld: false }), 25);
  assert.ok(getTvSeekCommitDelayMs({ hasKeyUpEvent: false, isKeyHeld: true }) >= 500);
  assert.equal(getTvSeekCommitDelayMs({ hasKeyUpEvent: false, isKeyHeld: false, isRapid: false }), 230);
  assert.equal(getTvSeekCommitDelayMs({ hasKeyUpEvent: false, isKeyHeld: false, isRapid: true }), 340);
});

import {
  isRemoteVolumeKeyCode,
  shouldSyncVolumeChangeInPlayer,
} from "./playerUxLogic.mjs";

test("remote volume keys are recognised and never treated as navigation", () => {
  assert.equal(isRemoteVolumeKeyCode(24), true); // VOLUME_UP
  assert.equal(isRemoteVolumeKeyCode(25), true); // VOLUME_DOWN
  assert.equal(isRemoteVolumeKeyCode(164), true); // VOLUME_MUTE
  assert.equal(isRemoteVolumeKeyCode(19), false); // DPAD_UP
  assert.equal(isRemoteVolumeKeyCode(20), false); // DPAD_DOWN
  assert.equal(isRemoteVolumeKeyCode(21), false); // DPAD_LEFT
  assert.equal(isRemoteVolumeKeyCode(22), false); // DPAD_RIGHT
  assert.equal(isRemoteVolumeKeyCode(23), false); // DPAD_CENTER / OK
  assert.equal(isRemoteVolumeKeyCode(85), false); // MEDIA_PLAY_PAUSE
  assert.equal(isRemoteVolumeKeyCode(0), false);
  assert.equal(isRemoteVolumeKeyCode(undefined), false);
});

test("TV volume changes stay with the system; phone keeps the player HUD", () => {
  assert.equal(shouldSyncVolumeChangeInPlayer({ tvMode: true }), false);
  assert.equal(shouldSyncVolumeChangeInPlayer({ tvMode: false }), true);
  assert.equal(shouldSyncVolumeChangeInPlayer({}), true);
  assert.equal(shouldSyncVolumeChangeInPlayer(), true);
});
