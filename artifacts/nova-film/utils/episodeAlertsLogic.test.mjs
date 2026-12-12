import test from "node:test";
import assert from "node:assert/strict";
import { makeAlertKey, normalizeAlertKind } from "./episodeAlertsLogic.mjs";

test("animation alert key matches the server dispatcher key (mediaType:tmdbId)", () => {
  assert.equal(makeAlertKey("animation", "tv:12345"), "animation::tv:12345");
  assert.equal(makeAlertKey("animation", "Movie:678"), "animation::movie:678");
});

test("unknown kinds fall back to animation, never to an anime kind", () => {
  assert.equal(normalizeAlertKind("anime"), "animation");
  assert.equal(normalizeAlertKind(""), "animation");
  assert.equal(normalizeAlertKind("drama"), "drama");
});

test("empty content key yields no alert key", () => {
  assert.equal(makeAlertKey("animation", ""), "");
  assert.equal(makeAlertKey("animation", null), "");
});
