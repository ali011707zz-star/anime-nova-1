import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateAvailabilityEarlyStop,
  shouldEmitIncompleteScan,
} from "./availabilityScanLogic.mjs";

test("early stop closes cleanly once 3+ sites including hardsub responded and 2.5s elapsed", () => {
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 3, hardsubCount: 1, elapsedSinceFirstMs: 2_000, totalElapsedMs: 3_000 }), false);
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 3, hardsubCount: 1, elapsedSinceFirstMs: 2_500, totalElapsedMs: 3_500 }), true);
});

test("early stop bounds waiting when only 1-2 sites responded or 0 sites responded", () => {
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 2, hardsubCount: 0, elapsedSinceFirstMs: 3_500, totalElapsedMs: 4_500 }), false);
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 2, hardsubCount: 0, elapsedSinceFirstMs: 4_000, totalElapsedMs: 5_000 }), true);
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 1, hardsubCount: 0, elapsedSinceFirstMs: 6_000, totalElapsedMs: 7_000 }), true);
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 0, hardsubCount: 0, elapsedSinceFirstMs: 0, totalElapsedMs: 9_000 }), false);
  assert.equal(evaluateAvailabilityEarlyStop({ siteCount: 0, hardsubCount: 0, elapsedSinceFirstMs: 0, totalElapsedMs: 10_500 }), true);
});

test("shouldEmitIncompleteScan suppresses spurious warning when early stop already returned 2+ active providers", () => {
  assert.equal(shouldEmitIncompleteScan({ providerQueueFinished: true, earlyStopped: true, timedOutCount: 1, foundSiteCount: 3 }), false);
  assert.equal(shouldEmitIncompleteScan({ providerQueueFinished: false, earlyStopped: false, timedOutCount: 1, foundSiteCount: 0 }), true);
  assert.equal(shouldEmitIncompleteScan({ providerQueueFinished: true, earlyStopped: false, timedOutCount: 1, foundSiteCount: 0 }), true);
  assert.equal(shouldEmitIncompleteScan({ providerQueueFinished: true, earlyStopped: false, timedOutCount: 1, foundSiteCount: 2 }), false);
});
