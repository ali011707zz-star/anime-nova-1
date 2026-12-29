import test from "node:test";
import assert from "node:assert/strict";
import { shouldAutoReloadOta } from "./otaAutoReloadLogic.mjs";

test("shouldAutoReloadOta allows instant reload on safe screens and defers during video playback", () => {
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: false, pathname: "/" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/" }), true);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/film/123" }), true);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/settings" }), true);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/film/watch" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/animation/watch" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/watch" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/stardima-player" }), false);
});
