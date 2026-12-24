import test from "node:test";
import assert from "node:assert/strict";
import { pickTmdbArabicTitle } from "./awArabicTitleLogic.mjs";

test("picks Arabic title only on strict original-title match", () => {
  assert.equal(pickTmdbArabicTitle([
    { media_type: "tv", name: "وقت المغامرة", original_name: "Adventure Time" },
  ], "Adventure Time"), "وقت المغامرة");
  assert.equal(pickTmdbArabicTitle([
    { media_type: "tv", name: "المغامرة", original_name: "Adventure Time: Fionna and Cake" },
  ], "Adventure Time"), null);
  assert.equal(pickTmdbArabicTitle([
    { media_type: "tv", name: "Adventure Time", original_name: "Adventure Time" },
  ], "Adventure Time"), null);
  assert.equal(pickTmdbArabicTitle([], "Adventure Time"), null);
});
