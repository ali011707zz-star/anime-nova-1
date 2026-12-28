import test from "node:test";
import assert from "node:assert/strict";
import {
  MOVIEBOX_WEB_ORIGIN,
  MOVIEBOX_WEB_REFERER,
  buildMovieBoxCdnHeaders,
  buildMovieBoxWebHeaders,
  createMovieBoxWebClientToken,
  isMovieBoxCdnUrl,
  isMovieBoxPlaceholderUrl,
  normalizeMovieBoxCaptions,
  normalizeMovieBoxStreams,
} from "./movieboxWebLogic.mjs";

test("createMovieBoxWebClientToken produces seconds,md5(reversed)", () => {
  const token = createMovieBoxWebClientToken(1700000000000);
  assert.match(token, /^1700000000,[0-9a-f]{32}$/);
  assert.equal(token, createMovieBoxWebClientToken(1700000000999));
});

test("isMovieBoxCdnUrl detects MovieBox hosts cleanly", () => {
  assert.equal(isMovieBoxCdnUrl("https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/play"), true);
  assert.equal(isMovieBoxCdnUrl("https://cdn.hakunaymatata.com/video/123.mp4"), true);
  assert.equal(isMovieBoxCdnUrl("https://movieboxhd.net/detail/abc"), true);
  assert.equal(isMovieBoxCdnUrl("https://example.com/movie.mp4"), false);
});

test("isMovieBoxPlaceholderUrl blocks the 23s anti-piracy trap URL", () => {
  assert.equal(
    isMovieBoxPlaceholderUrl("https://macdn.aoneroom.com/other/b164fbfb4347792950bdfbfb563d39d9.mp4"),
    true,
  );
  assert.equal(isMovieBoxPlaceholderUrl("https://cdn.aoneroom.com/movies/real-1080p.mp4"), false);
  assert.equal(isMovieBoxPlaceholderUrl(""), true);
});

test("buildMovieBoxCdnHeaders and buildMovieBoxWebHeaders include anti-429 headers and identity encoding", () => {
  const cdn = buildMovieBoxCdnHeaders("NovaUA/1.0");
  assert.equal(cdn.Referer, MOVIEBOX_WEB_REFERER);
  assert.equal(cdn.Origin, MOVIEBOX_WEB_ORIGIN);
  assert.equal(cdn["Accept-Encoding"], "identity");
  assert.equal(cdn["User-Agent"], "NovaUA/1.0");

  const web = buildMovieBoxWebHeaders("NovaUA/1.0", 1700000000000);
  assert.equal(web.Origin, MOVIEBOX_WEB_ORIGIN);
  assert.equal(web.Referer, MOVIEBOX_WEB_REFERER);
  assert.equal(web["Accept-Encoding"], "identity");
  assert.match(web["X-Client-Token"], /^1700000000,[0-9a-f]{32}$/);
});

test("normalizeMovieBoxStreams strips placeholder/DRM/dupes and sorts by highest resolution", () => {
  const out = normalizeMovieBoxStreams([
    { id: "trap", url: "https://macdn.aoneroom.com/b164fbfb4347792950bdfbfb563d39d9.mp4", resolution: 1080 },
    { id: "drm", url: "https://cdn.aoneroom.com/drm.mp4", resolution: 1080, hasDrm: true },
    { id: "sd", url: "https://cdn.aoneroom.com/480.mp4", resolutions: "480p" },
    { id: "fhd", url: "https://cdn.aoneroom.com/1080.mp4", resolution: 1080 },
    { id: "dup", url: "https://cdn.aoneroom.com/1080.mp4", resolution: 720 },
  ]);
  assert.deepEqual(out.map((x) => x.id), ["fhd", "sd"]);
  assert.equal(out[0].resolution, 1080);
  assert.equal(out[1].resolution, 480);
});

test("normalizeMovieBoxCaptions puts Arabic first and filters other languages", () => {
  const out = normalizeMovieBoxCaptions([
    { lan: "fr", lanName: "French", url: "https://cdn.aoneroom.com/fr.srt" },
    { lan: "en", lanName: "English", url: "https://cdn.aoneroom.com/en.srt" },
    { lan: "ar-SA", lanName: "العَرَبِيَّة", url: "https://cdn.aoneroom.com/ar.srt" },
    { lan: "ar", lanName: "Arabic", url: "https://cdn.aoneroom.com/ar.srt" },
  ]);
  assert.deepEqual(out.map((x) => x.lan), ["ar", "en"]);
  assert.equal(out[0].lanName, "العربية");
});
