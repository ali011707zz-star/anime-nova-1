import test from "node:test";
import assert from "node:assert/strict";
import {
  computeServerStaggerDelay,
  shouldAnimateServerLayout,
  createTimedServerCache,
} from "./serverSmoothLogic.mjs";

test("computeServerStaggerDelay staggers early items and caps delay for long lists", () => {
  assert.equal(computeServerStaggerDelay(0), 0);
  assert.equal(computeServerStaggerDelay(1), 28);
  assert.equal(computeServerStaggerDelay(3), 84);
  assert.equal(computeServerStaggerDelay(5), 140);
  assert.equal(computeServerStaggerDelay(20), 140);
  assert.equal(computeServerStaggerDelay(-2), 0);
});

test("shouldAnimateServerLayout throttles rapid SSE bursts cleanly", () => {
  assert.equal(shouldAnimateServerLayout(0, 2, 0, 1000), true);
  assert.equal(shouldAnimateServerLayout(2, 3, 1000, 1100, 240), false);
  assert.equal(shouldAnimateServerLayout(2, 3, 1000, 1300, 240), true);
  assert.equal(shouldAnimateServerLayout(3, 3, 1000, 2000, 240), false);
  assert.equal(shouldAnimateServerLayout(3, 0, 1000, 2000, 240), false);
});

test("createTimedServerCache expires entries and enforces LRU maxEntries", () => {
  const cache = createTimedServerCache(1000, 2);
  cache.set("a", [1], 100);
  cache.set("b", [2], 200);
  assert.deepEqual(cache.get("a", 300), [1]); // refreshes "a" as MRU
  cache.set("c", [3], 400); // evicts "b"
  assert.equal(cache.get("b", 450), null);
  assert.deepEqual(cache.get("a", 450), [1]);
  assert.equal(cache.get("a", 1200), null); // expired
});
