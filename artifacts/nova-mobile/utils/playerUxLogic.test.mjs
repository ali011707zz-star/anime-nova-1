import test from "node:test";
import assert from "node:assert/strict";
import {
  findActiveSubtitleCue,
  resolveStableSubtitleTime,
  resolveDoubleTapSide,
  resolveTvBackAction,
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
