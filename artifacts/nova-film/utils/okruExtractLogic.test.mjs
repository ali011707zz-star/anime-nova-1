import test from "node:test";
import assert from "node:assert/strict";
import { extractMediaUrlFromHtml } from "./directStreamModeLogic.mjs";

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
