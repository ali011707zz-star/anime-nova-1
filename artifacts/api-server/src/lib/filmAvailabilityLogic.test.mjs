import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availabilityKey, recordPositive, recordEmpty, entryState, isHidden,
  EMPTY_TTL_MS, CONFIRMED_TTL_MS, FAILURE_SEPARATION_MS,
} from "./filmAvailabilityLogic.mjs";

const T = 1_800_000_000_000;

test("unknown always shown", () => {
  assert.equal(isHidden(null, T, true), false);
  assert.equal(entryState(null, T), "unknown");
});

test("one failure does not hide, second separated failure hides", () => {
  let e = recordEmpty(null, T, "client");
  assert.equal(isHidden(e, T, true), false);
  e = recordEmpty(e, T + FAILURE_SEPARATION_MS + 1, "client");
  assert.equal(e.state, "empty");
  assert.equal(isHidden(e, T + FAILURE_SEPARATION_MS + 2, true), true);
});

test("failures too close together do not count twice", () => {
  let e = recordEmpty(null, T, "client");
  e = recordEmpty(e, T + 60_000, "client");
  assert.equal(e.failures, 1);
  assert.equal(isHidden(e, T + 60_000, true), false);
});

test("empty expires after TTL and shows again", () => {
  let e = recordEmpty(null, T, "client");
  e = recordEmpty(e, T + FAILURE_SEPARATION_MS + 1, "client");
  assert.equal(entryState(e, T + EMPTY_TTL_MS + FAILURE_SEPARATION_MS + 2), "unknown");
});

test("positive overrides empty and expires after confirmed TTL", () => {
  let e = recordEmpty(null, T, "client");
  e = recordEmpty(e, T + FAILURE_SEPARATION_MS + 1, "client");
  e = recordPositive(e, T + FAILURE_SEPARATION_MS + 2, "client", 5);
  assert.equal(e.state, "confirmed");
  assert.equal(isHidden(e, T + FAILURE_SEPARATION_MS + 3, true), false);
  assert.equal(entryState(e, T + CONFIRMED_TTL_MS + FAILURE_SEPARATION_MS + 3), "unknown");
});

test("kill switch shows everything", () => {
  let e = recordEmpty(null, T, "client");
  e = recordEmpty(e, T + FAILURE_SEPARATION_MS + 1, "client");
  assert.equal(isHidden(e, T + FAILURE_SEPARATION_MS + 2, false), false);
});

test("keys distinguish work and episode", () => {
  assert.equal(availabilityKey("tv", 123), "tv:123");
  assert.equal(availabilityKey("tv", 123, 2, 3), "tv:123:s2e3");
  assert.equal(availabilityKey("movie", 9, 1, 1), "movie:9:s1e1");
});
