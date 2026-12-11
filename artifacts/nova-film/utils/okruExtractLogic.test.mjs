import test from "node:test";
import assert from "node:assert/strict";
import { extractMediaUrlFromHtml, buildEmbedHeaderStrategies, cookieHeaderFromSetCookie } from "./directStreamModeLogic.mjs";

function okruHtml(metadata) {
  const opts = { flashvars: { metadata } };
  const attr = JSON.stringify(opts).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<div data-options="${attr}"></div>`;
}

test("okru metadata as object keeps signed HLS parameters", () => {
  const hls = "https://vd1.okcdn.ru/video.m3u8?cmd=videoPlayerCdn&expires=123&srcIp=1.2.3.4&sig=abc";
  const out = extractMediaUrlFromHtml(okruHtml({ hlsManifestUrl: hls, videos: [] }),
    "https://www.ok.ru/videoembed/123", "okru");
  assert.equal(out.type, "hls");
  assert.equal(out.url, hls);
});

test("okru metadata as JSON string still works", () => {
  const hls = "https://vd1.okcdn.ru/video.m3u8?cmd=videoPlayerCdn&expires=123&sig=abc";
  const out = extractMediaUrlFromHtml(okruHtml(JSON.stringify({ hlsManifestUrl: hls })),
    "https://www.ok.ru/videoembed/123", "okru");
  assert.equal(out.url, hls);
});


test("buildEmbedHeaderStrategies retries RE-style header combinations in order", () => {
  const strategies = buildEmbedHeaderStrategies(
    "https://vidmoly.to/embed-abc.html",
    "https://ww1.asia2tv.pw/episode-1/",
    "MOBILE-UA",
    "DESKTOP-UA",
  );
  assert.deepEqual(strategies.map((x) => x.name), ["mobile-episode", "desktop-episode", "desktop-origin"]);
  assert.equal(strategies[0].userAgent, "MOBILE-UA");
  assert.equal(strategies[1].userAgent, "DESKTOP-UA");
  assert.equal(strategies[1].referer, "https://ww1.asia2tv.pw/episode-1/");
  assert.equal(strategies[2].referer, "https://vidmoly.to/");

  const noRef = buildEmbedHeaderStrategies("https://ok.ru/videoembed/123", "", "M", "D");
  assert.deepEqual(noRef.map((x) => x.name), ["mobile-episode", "desktop-episode"]);
  assert.equal(noRef[0].referer, "https://ok.ru/");
});

test("cookieHeaderFromSetCookie keeps session pairs across the redirect hop", () => {
  assert.equal(
    cookieHeaderFromSetCookie(["sid=abc123; Path=/; HttpOnly", "lang=en; Path=/"]),
    "sid=abc123; lang=en",
  );
  assert.equal(
    cookieHeaderFromSetCookie("sid=abc123; Path=/, lang=en; Path=/"),
    "sid=abc123; lang=en",
  );
  assert.equal(cookieHeaderFromSetCookie(null), "");
  assert.equal(cookieHeaderFromSetCookie(""), "");
});
