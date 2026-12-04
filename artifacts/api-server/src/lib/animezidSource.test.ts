import test from "node:test";
import assert from "node:assert/strict";
import {
  ANIMEZID_BROWSER_UA,
  EMBED_PROXY_UA,
  buildPlaybackAuthHeader,
  parseAnimeZidSourceTier,
  shouldRetryAnimeZidSessionError,
  unsealXorToken,
} from "./animezidSource.js";

test("ANIMEZID_BROWSER_UA uses modern mobile Chrome while EMBED_PROXY_UA matches hls-proxy", () => {
  assert.match(ANIMEZID_BROWSER_UA, /Chrome\/13[1-9]\./);
  assert.doesNotMatch(ANIMEZID_BROWSER_UA, /Chrome\/124\./);
  assert.match(EMBED_PROXY_UA, /Chrome\/124\.0\.0\.0/);
});

test("parseAnimeZidSourceTier extracts MegaMax tiers and base source id", () => {
  assert.deepEqual(parseAnimeZidSourceTier("src_abc__mm720"), { baseId: "src_abc", tier: "mm720" });
  assert.deepEqual(parseAnimeZidSourceTier("src_abc__mm1080"), { baseId: "src_abc", tier: "mm1080" });
  assert.deepEqual(parseAnimeZidSourceTier("src_abc__mmalt"), { baseId: "src_abc", tier: "mmalt" });
  assert.deepEqual(parseAnimeZidSourceTier("src_uqload"), { baseId: "src_uqload", tier: "default" });
});

test("shouldRetryAnimeZidSessionError retries only stale session 403/404 errors", () => {
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_403")), true);
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_404")), true);
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_resolve_http_500")), false);
  assert.equal(shouldRetryAnimeZidSessionError(new Error("animezid_launch_url_empty")), false);
});

test("unsealXorToken and buildPlaybackAuthHeader produce deterministic valid auth headers", () => {
  const token = "a".repeat(64);
  const mask = "0".repeat(64);
  assert.equal(unsealXorToken(token, mask), token);
  assert.equal(unsealXorToken("short", mask), "");
  assert.deepEqual(buildPlaybackAuthHeader("https://animezid.org/web-playback/sessions", "csrf-1", ""), {
    "X-Playback-CSRF": "csrf-1",
  });
  const proofHdr = buildPlaybackAuthHeader("https://animezid.org/web-playback/sessions", "", token);
  assert.match(proofHdr["X-Playback-Proof"], /^[a-f0-9]{64}$/);
});
