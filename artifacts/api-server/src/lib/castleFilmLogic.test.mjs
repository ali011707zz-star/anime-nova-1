import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  deriveCastleAesKey,
  decryptCastlePayload,
  pickBestCastleCandidate,
  pickOriginalCastleAudioTrack,
  isSignedCastleUrl,
  isCastlePreviewStream,
} from "./castleFilmLogic.mjs";

test("deriveCastleAesKey & decryptCastlePayload round-trip AES-128-CBC", () => {
  const key = deriveCastleAesKey(Buffer.from("1234567890").toString("base64"));
  assert.equal(key.length, 16);
  const cipher = crypto.createCipheriv("aes-128-cbc", key, key);
  const enc = Buffer.concat([cipher.update(JSON.stringify({ code: 200, ok: true }), "utf8"), cipher.final()]).toString("base64");
  const dec = decryptCastlePayload(enc, key);
  assert.deepEqual(dec, { code: 200, ok: true });
});

test("pickBestCastleCandidate prefers exact title + matching movie/tv type", () => {
  const rows = [
    { movieId: "1", title: "Inception Behind the Scenes", movieType: 2 },
    { movieId: "2", title: "Inception", movieType: 1 },
    { movieId: "3", title: "Inception", movieType: 2, publishTime: Date.UTC(2010, 6, 16) },
  ];
  const hit = pickBestCastleCandidate(rows, "Inception", "movie", 2010);
  assert.equal(hit?.movieId, "3");
});

test("pickOriginalCastleAudioTrack picks original Korean/English and refuses Hindi dub for non-Indian titles", () => {
  const squidTracks = [
    { languageId: 1018, languageName: "Hindi" },
    { languageId: 1005, languageName: "Korean" },
    { languageId: 1003, languageName: "English" },
  ];
  assert.equal(pickOriginalCastleAudioTrack(squidTracks, "ko")?.languageId, "1005");
  assert.equal(pickOriginalCastleAudioTrack(squidTracks, "en")?.languageId, "1003");

  const hindiOnlyForWestern = [{ languageId: 1018, languageName: "Hindi" }];
  assert.equal(pickOriginalCastleAudioTrack(hindiOnlyForWestern, "en"), null);
  assert.equal(pickOriginalCastleAudioTrack(hindiOnlyForWestern, "hi")?.languageId, "1018");
});

test("isSignedCastleUrl & isCastlePreviewStream detect signatures and preview traps", () => {
  assert.equal(isSignedCastleUrl("https://img1.hscow.com/x/720/index.m3u8?Signature=abc"), true);
  assert.equal(isSignedCastleUrl("https://img1.hscow.com/x/720/index.m3u8"), false);
  assert.equal(isCastlePreviewStream({ isPreview: true, videoUrl: "https://a/b.m3u8" }), true);
  assert.equal(isCastlePreviewStream({ isPreview: false, videoUrl: "https://a/index_preview.m3u8" }), true);
  assert.equal(isCastlePreviewStream({ isPreview: false, videoUrl: "https://a/index_287.m3u8" }), false);
});

test("pickBestCastleCandidate rejects sequel and year mismatch", () => {
  const rows = [
    { movieId: "1", title: "Avatar 2", movieType: 2, publishTime: Date.UTC(2022, 11, 16) },
    { movieId: "2", title: "Avatar: The Way of Water", movieType: 2, publishTime: Date.UTC(2022, 11, 16) },
    { movieId: "3", title: "Avatar", movieType: 1, publishTime: Date.UTC(2009, 11, 18) },
  ];
  // Looking for Avatar (2009) movie must NOT pick Avatar 2 or TV series
  assert.equal(pickBestCastleCandidate(rows, "Avatar", "movie", 2009), null);
  // Adding the exact movie returns id "4"
  rows.push({ movieId: "4", title: "Avatar", movieType: 2, publishTime: Date.UTC(2009, 11, 18) });
  const hit = pickBestCastleCandidate(rows, "Avatar", "movie", 2009);
  assert.equal(hit?.movieId, "4");
});
