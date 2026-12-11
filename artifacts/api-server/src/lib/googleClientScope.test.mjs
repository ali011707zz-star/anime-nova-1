import test from "node:test";
import assert from "node:assert/strict";
import { isGoogleAudienceAllowed } from "./googleClientScope.mjs";

const legacyAndroid =
  "413058110781-cbielvl5jhrf2bje392f8l9fnulvegp7.apps.googleusercontent.com";
const filmAndroid = "film-android-client.apps.googleusercontent.com";

test("film falls back to legacy shared clients before separate project exists", () => {
  assert.equal(isGoogleAudienceAllowed("film", legacyAndroid, {}), true);
  assert.equal(isGoogleAudienceAllowed("anime", legacyAndroid, {}), true);
});

test("configured film clients are exclusive to film scope", () => {
  const env = { GOOGLE_FILM_ANDROID_CLIENT_ID: filmAndroid };
  assert.equal(isGoogleAudienceAllowed("film", filmAndroid, env), true);
  assert.equal(isGoogleAudienceAllowed("film", legacyAndroid, env), false);
  assert.equal(isGoogleAudienceAllowed("anime", filmAndroid, env), false);
  assert.equal(isGoogleAudienceAllowed("anime", legacyAndroid, env), true);
});

test("missing audience is rejected", () => {
  assert.equal(isGoogleAudienceAllowed("film", "", {}), false);
});
