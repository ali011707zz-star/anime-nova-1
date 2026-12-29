import test from "node:test";
import assert from "node:assert/strict";
import { isGoogleAudienceAllowed, resolveGoogleAuthScope, KNOWN_FILM_GOOGLE_CLIENT_IDS } from "./googleClientScope.mjs";

const legacyAndroid =
  "413058110781-cbielvl5jhrf2bje392f8l9fnulvegp7.apps.googleusercontent.com";
const filmAndroid = "film-android-client.apps.googleusercontent.com";

test("film falls back to legacy shared clients before separate project exists", () => {
  assert.equal(isGoogleAudienceAllowed("film", legacyAndroid, {}), true);
  assert.equal(isGoogleAudienceAllowed("anime", legacyAndroid, {}), true);
  assert.equal(isGoogleAudienceAllowed("film", KNOWN_FILM_GOOGLE_CLIENT_IDS[0], {}), true);
});

test("configured film clients are exclusive to film scope", () => {
  const env = { GOOGLE_FILM_ANDROID_CLIENT_ID: filmAndroid };
  assert.equal(isGoogleAudienceAllowed("film", filmAndroid, env), true);
  assert.equal(isGoogleAudienceAllowed("film", legacyAndroid, env), false);
  assert.equal(isGoogleAudienceAllowed("anime", filmAndroid, env), false);
  assert.equal(isGoogleAudienceAllowed("anime", legacyAndroid, env), true);
});

test("implicit anime scope safely routes exclusive film Google client tokens to film", () => {
  const env = { GOOGLE_FILM_ANDROID_CLIENT_ID: filmAndroid };
  assert.deepEqual(resolveGoogleAuthScope("anime", filmAndroid, false, env), { ok: true, scope: "film" });
  assert.deepEqual(resolveGoogleAuthScope("anime", KNOWN_FILM_GOOGLE_CLIENT_IDS[0], false, {}), { ok: true, scope: "film" });
  // Explicit anime scope must still reject film tokens
  assert.deepEqual(resolveGoogleAuthScope("anime", filmAndroid, true, env), { ok: false, scope: "anime" });
  // Explicit film scope rejects anime tokens when film env is configured
  assert.deepEqual(resolveGoogleAuthScope("film", legacyAndroid, true, env), { ok: false, scope: "film" });
  // Anime tokens continue to succeed for anime
  assert.deepEqual(resolveGoogleAuthScope("anime", legacyAndroid, false, env), { ok: true, scope: "anime" });
});

test("missing audience is rejected", () => {
  assert.equal(isGoogleAudienceAllowed("film", "", {}), false);
  assert.deepEqual(resolveGoogleAuthScope("anime", "", false, {}), { ok: false, scope: "anime" });
});
