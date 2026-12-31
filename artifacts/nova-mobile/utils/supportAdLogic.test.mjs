import test from "node:test";
import assert from "node:assert/strict";
import {
  SUPPORT_AD_COOLDOWN_MS,
  parseSupportAdCount,
  canTriggerSupportAd,
  formatSupportAdResultMessage,
} from "./supportAdLogic.mjs";

test("parseSupportAdCount handles valid, empty, and invalid values", () => {
  assert.equal(parseSupportAdCount("7"), 7);
  assert.equal(parseSupportAdCount(null), 0);
  assert.equal(parseSupportAdCount("-3"), 0);
  assert.equal(parseSupportAdCount("abc"), 0);
});

test("canTriggerSupportAd blocks concurrent clicks and enforces short cooldown", () => {
  assert.deepEqual(canTriggerSupportAd({ inFlight: true, now: 100_000 }), { ok: false, waitSec: 0 });
  assert.deepEqual(
    canTriggerSupportAd({ inFlight: false, lastCompletedAt: 100_000, now: 103_200 }),
    { ok: false, waitSec: 7 },
  );
  assert.deepEqual(
    canTriggerSupportAd({ inFlight: false, lastCompletedAt: 100_000, now: 100_000 + SUPPORT_AD_COOLDOWN_MS }),
    { ok: true, waitSec: 0 },
  );
});

test("formatSupportAdResultMessage returns clear Arabic feedback for every outcome", () => {
  assert.ok(formatSupportAdResultMessage("rewarded").includes("شكراً"));
  assert.ok(formatSupportAdResultMessage("closed_early").includes("إغلاق"));
  assert.ok(formatSupportAdResultMessage("no_fill").includes("لا يتوفر"));
  assert.ok(formatSupportAdResultMessage("timeout").includes("الإنترنت"));
});
