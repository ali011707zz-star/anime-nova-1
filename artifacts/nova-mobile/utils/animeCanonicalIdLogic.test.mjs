import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeExternalIdSource,
  resolveCanonicalAnimeIdentity,
} from "./animeCanonicalIdLogic.mjs";

test("linked Kitsu entry resolves to the canonical AniList id without source", () => {
  // Mazica Party shape: Kitsu 44218 linked server-side to AniList 130512.
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({
      routeId: "44218",
      routeSource: "kitsu",
      media: { id: 130512 },
    }),
    { id: "130512", source: "", isCanonical: true },
  );
});

test("unlinked external entry keeps its id and source", () => {
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({
      routeId: "44218",
      routeSource: "kitsu",
      media: { id: 44218, idSource: "kitsu" },
    }),
    { id: "44218", source: "kitsu", isCanonical: false },
  );
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({
      routeId: "123",
      routeSource: "mal",
      media: { id: 123, idSource: "mal" },
    }),
    { id: "123", source: "mal", isCanonical: false },
  );
});

test("synthetic fallback reusing the external route id is not canonical", () => {
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({
      routeId: "44218",
      routeSource: "kitsu",
      media: { id: 44218 },
    }),
    { id: "44218", source: "kitsu", isCanonical: false },
  );
});

test("related season entry is canonical even beside an external route", () => {
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({
      routeId: "44218",
      routeSource: "kitsu",
      media: { id: 44218 },
      mediaIsRouteEntry: false,
    }),
    { id: "44218", source: "", isCanonical: true },
  );
});

test("plain AniList entry stays canonical", () => {
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({
      routeId: "130512",
      routeSource: "",
      media: { id: 130512 },
    }),
    { id: "130512", source: "", isCanonical: true },
  );
});

test("media not loaded yet falls back to the route identity", () => {
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({ routeId: "44218", routeSource: "kitsu", media: null }),
    { id: "44218", source: "kitsu", isCanonical: false },
  );
  assert.deepEqual(
    resolveCanonicalAnimeIdentity({ routeId: "130512", routeSource: "", media: null }),
    { id: "130512", source: "", isCanonical: true },
  );
  assert.deepEqual(resolveCanonicalAnimeIdentity({}), {
    id: "",
    source: "",
    isCanonical: false,
  });
});

test("normalizeExternalIdSource only accepts mal/kitsu", () => {
  assert.equal(normalizeExternalIdSource("MAL"), "mal");
  assert.equal(normalizeExternalIdSource(" kitsu "), "kitsu");
  assert.equal(normalizeExternalIdSource("anslayer"), "");
  assert.equal(normalizeExternalIdSource(undefined), "");
});
