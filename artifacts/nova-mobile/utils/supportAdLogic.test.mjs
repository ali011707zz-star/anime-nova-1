import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSupportAdCount,
  canTriggerSupportAd,
  extractLevelPlayError,
  formatSupportAdDiagnostic,
  formatSupportAdResultMessage,
} from "./supportAdLogic.mjs";

test("parseSupportAdCount parses valid positive integers and clamps invalid inputs to 0", () => {
  assert.equal(parseSupportAdCount("5"), 5);
  assert.equal(parseSupportAdCount(12), 12);
  assert.equal(parseSupportAdCount("0"), 0);
  assert.equal(parseSupportAdCount("-3"), 0);
  assert.equal(parseSupportAdCount(null), 0);
  assert.equal(parseSupportAdCount("abc"), 0);
});

test("canTriggerSupportAd enforces inFlight lock and 10s cooldown", () => {
  assert.deepEqual(canTriggerSupportAd({ inFlight: true, lastCompletedAt: 0, now: 1000 }), {
    ok: false,
    waitSec: 0,
  });
  assert.deepEqual(canTriggerSupportAd({ inFlight: false, lastCompletedAt: 0, now: 1000 }), {
    ok: true,
    waitSec: 0,
  });
  assert.deepEqual(
    canTriggerSupportAd({ inFlight: false, lastCompletedAt: 10_000, now: 14_200 }),
    { ok: false, waitSec: 6 }
  );
  assert.deepEqual(
    canTriggerSupportAd({ inFlight: false, lastCompletedAt: 10_000, now: 20_000 }),
    { ok: true, waitSec: 0 }
  );
});

test("extractLevelPlayError & formatSupportAdDiagnostic format LevelPlay errors cleanly", () => {
  assert.deepEqual(
    extractLevelPlayError({ errorCode: 509, errorMessage: "No ads to show" }),
    { code: "509", message: "No ads to show" }
  );
  assert.equal(
    formatSupportAdDiagnostic("load", { errorCode: 624, errorMessage: "Invalid ad unit" }),
    "load:624 — Invalid ad unit"
  );
  assert.equal(formatSupportAdDiagnostic("timeout"), "timeout");
});

test("formatSupportAdResultMessage returns clear Arabic feedback for all statuses", () => {
  assert.ok(formatSupportAdResultMessage("rewarded").includes("شكراً"));
  assert.ok(formatSupportAdResultMessage("closed_early").includes("إغلاق"));
  assert.ok(formatSupportAdResultMessage("no_fill").includes("لا يتوفر"));
  assert.ok(formatSupportAdResultMessage("timeout").includes("وقتاً"));
  assert.ok(formatSupportAdResultMessage("init_failed").includes("تهيئة"));
  assert.ok(formatSupportAdResultMessage("unsupported").includes("أندرويد"));
});
