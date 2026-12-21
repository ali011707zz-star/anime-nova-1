import assert from "node:assert/strict";
import test from "node:test";
import { plausibleAniListId, isPlausibleAniListId } from "./anilistIdLogic.mjs";

test("real AniList ids pass", () => {
  assert.equal(plausibleAniListId(21), 21);
  assert.equal(plausibleAniListId("154587"), 154587);
  assert.equal(plausibleAniListId(1_000_000), 1_000_000);
});

test("synthetic hash ids are unresolved, never forwarded", () => {
  assert.equal(plausibleAniListId(1827668886), undefined);
  assert.equal(plausibleAniListId(1_000_001), undefined);
  assert.equal(isPlausibleAniListId(1827668886), false);
});

test("junk ids are unresolved", () => {
  for (const v of [0, -5, NaN, Infinity, 1.5, "", null, undefined, "abc"]) {
    assert.equal(plausibleAniListId(v), undefined, String(v));
  }
});
