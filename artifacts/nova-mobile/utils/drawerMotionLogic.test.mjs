import test from "node:test";
import assert from "node:assert/strict";
import {
  clampDrawerDragX,
  computeDrawerBackdropOpacity,
  computeDrawerWidth,
  computeRemainingCloseDuration,
  getDrawerHiddenTranslateX,
  shouldCaptureDrawerPan,
  shouldCloseDrawerOnSwipe,
} from "./drawerMotionLogic.mjs";

test("computeDrawerWidth caps appropriately for phone, tablet, and TV", () => {
  assert.equal(computeDrawerWidth(390, false), 316);
  assert.equal(computeDrawerWidth(360, false), 295);
  assert.equal(computeDrawerWidth(1280, true), 320);
  assert.equal(computeDrawerWidth(800, true), 256);
});

test("getDrawerHiddenTranslateX hides panel cleanly off the physical left edge", () => {
  assert.equal(getDrawerHiddenTranslateX(316), -316);
  assert.equal(getDrawerHiddenTranslateX(280), -280);
});

test("clampDrawerDragX clamps leftward dismissal and applies subtle rightward rubber-band", () => {
  assert.equal(clampDrawerDragX(0, 310), 0);
  assert.equal(clampDrawerDragX(-150, 310), -150);
  assert.equal(clampDrawerDragX(-999, 310), -310);
  const rightPull = clampDrawerDragX(200, 310);
  assert.ok(rightPull > 0 && rightPull <= 14);
});

test("computeDrawerBackdropOpacity stays synchronized with left-edge drag progress", () => {
  assert.equal(computeDrawerBackdropOpacity(0, 300), 1);
  assert.equal(computeDrawerBackdropOpacity(-150, 300), 0.5);
  assert.equal(computeDrawerBackdropOpacity(-300, 300), 0);
  assert.equal(computeDrawerBackdropOpacity(10, 300), 1);
});

test("shouldCloseDrawerOnSwipe closes on leftward distance threshold or crisp leftward flick", () => {
  assert.equal(shouldCloseDrawerOnSwipe({ dx: -95, vx: -0.1, drawerWidth: 300 }), true);
  assert.equal(shouldCloseDrawerOnSwipe({ dx: -30, vx: -0.65, drawerWidth: 300 }), true);
  assert.equal(shouldCloseDrawerOnSwipe({ dx: -40, vx: -0.05, drawerWidth: 300 }), false);
  assert.equal(shouldCloseDrawerOnSwipe({ dx: -110, vx: 0.6, drawerWidth: 300 }), false);
  assert.equal(shouldCloseDrawerOnSwipe({ dx: 60, vx: 0.4, drawerWidth: 300 }), false);
});

test("shouldCaptureDrawerPan captures leftward drag and ignores vertical scrolling / TV mode", () => {
  assert.equal(shouldCaptureDrawerPan({ dx: -24, dy: 4, tvMode: false }), true);
  assert.equal(shouldCaptureDrawerPan({ dx: -14, dy: 28, tvMode: false }), false);
  assert.equal(shouldCaptureDrawerPan({ dx: 24, dy: 2, tvMode: false }), false);
  assert.equal(shouldCaptureDrawerPan({ dx: -40, dy: 0, tvMode: true }), false);
});

test("computeRemainingCloseDuration shortens proportionally when partially dragged left", () => {
  const full = computeRemainingCloseDuration(0, 300, false);
  const half = computeRemainingCloseDuration(-150, 300, false);
  const almostDone = computeRemainingCloseDuration(-290, 300, false);
  assert.equal(full, 195);
  assert.ok(half < full && half >= 95);
  assert.equal(almostDone, 95);
});
