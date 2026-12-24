import test from "node:test";
import assert from "node:assert/strict";
import { extrapolatePosition, shouldReleasePendingSeek } from "./novaMedia3ProgressLogic.mjs";

test("position keeps advancing by wall clock if a native progress event is dropped", () => {
  const pos = extrapolatePosition({ anchorPos: 687, anchorAt: 1_000_000, now: 1_023_000, rate: 1, playing: true, ready: true, duration: 1426 });
  assert.equal(pos, 710);
});

test("paused or buffering position stays at the anchor", () => {
  assert.equal(extrapolatePosition({ anchorPos: 687, anchorAt: 0, now: 60_000, playing: false, ready: true, duration: 1426 }), 687);
  assert.equal(extrapolatePosition({ anchorPos: 687, anchorAt: 0, now: 60_000, playing: true, ready: false, duration: 1426 }), 687);
});

test("extrapolated position respects playback rate and duration cap", () => {
  assert.equal(extrapolatePosition({ anchorPos: 100, anchorAt: 0, now: 10_000, rate: 2, playing: true, ready: true, duration: 115 }), 115);
});

test("pending seek releases once playback overtakes the target", () => {
  assert.equal(shouldReleasePendingSeek({ pos: 720, target: 687, playing: true }), true);
  assert.equal(shouldReleasePendingSeek({ pos: 688, target: 687, playing: false }), true);
  assert.equal(shouldReleasePendingSeek({ pos: 650, target: 687, playing: true }), false);
  assert.equal(shouldReleasePendingSeek({ pos: 720, target: 687, playing: false }), false);
});
