import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWebPlaybackCandidates,
  expandWebPlaybackCandidates,
  getWebDirectRequestHeaders,
  isBrowserDirectMediaUrl,
  isBrowserNonIframeMediaUrl,
  stripDirectSegsParam,
} from "./webStreamRouting.mjs";

test("getWebDirectRequestHeaders enables v1.0.11 direct mode headers", () => {
  const h = getWebDirectRequestHeaders("tok_123");
  assert.equal(h["X-Nova-Direct-Mode"], "1");
  assert.equal(h["X-Nova-Version"], "1.0.11");
  assert.equal(h["X-App-Token"], "tok_123");
});

test("stripDirectSegsParam strips directSegs=1 cleanly while preserving other params", () => {
  assert.equal(
    stripDirectSegsParam("/api/anime/hls-proxy?url=abc&ref=def&directSegs=1"),
    "/api/anime/hls-proxy?url=abc&ref=def",
  );
  assert.equal(
    stripDirectSegsParam("/api/anime/hls-proxy?directSegs=1&url=abc"),
    "/api/anime/hls-proxy?url=abc",
  );
});

test("Kawaii MP4 plays directly with no-referrer AND includes VPS proxy fallback", () => {
  const plan = buildWebPlaybackCandidates({
    site: "kawaii",
    directType: "mp4",
    deliveryMode: "direct",
    directUrl: "https://video.kawaii-anime.com/video/101922-ep1",
    headers: { Referer: "https://kawaiianime.cc/" },
  });
  assert.equal(plan.primaryUrl, "https://video.kawaii-anime.com/video/101922-ep1");
  assert.equal(plan.isDirect, true);
  assert.equal(plan.isHls, false);
  assert.equal(plan.needsNoReferrer, true);
  assert.equal(plan.fallbackUrls.length, 1);
  assert.ok(plan.fallbackUrls[0].startsWith("/api/anime/video-proxy?"));
  assert.ok(plan.fallbackUrls[0].includes("kawaiianime.cc"));
});

test("Pixeldrain routes via VPS proxy (browsers get 403 ORB) while MediaFire CDN plays directly", () => {
  const pdUrl = "https://pixeldrain.com/api/file/J4kxXwYY";
  const mfUrl = "https://download1075.mediafire.com/abc123/xyz456/Episode1.mp4";
  assert.equal(isBrowserDirectMediaUrl(pdUrl, { site: "animewitcher" }), false);
  assert.equal(isBrowserNonIframeMediaUrl(pdUrl), true);
  assert.equal(isBrowserDirectMediaUrl(mfUrl, { site: "anifox" }), true);
  assert.equal(isBrowserNonIframeMediaUrl(mfUrl), true);

  const pdPlan = buildWebPlaybackCandidates({ site: "animewitcher", directUrl: pdUrl, directType: "mp4" });
  assert.ok(pdPlan.primaryUrl.startsWith("/api/anime/video-proxy?"));
  assert.equal(pdPlan.isDirect, false);

  const mfPlan = buildWebPlaybackCandidates({ site: "anifox", directUrl: mfUrl, directType: "mp4" });
  assert.equal(mfPlan.primaryUrl, mfUrl);
  assert.equal(mfPlan.isDirect, true);
  assert.equal(mfPlan.fallbackUrls.length, 1);
});

test("Reflix / RE DUB directSegs=1 strips directSegs for browser CORS safety", () => {
  const plan = buildWebPlaybackCandidates({
    site: "reflix",
    directType: "hls",
    deliveryMode: "direct",
    directUrl: "/api/anime/hls-proxy?url=https%3A%2F%2Ffetch8.flixcloud.cc%2Fmaster.m3u8&ref=https%3A%2F%2Fflixcloud.cc%2F&directSegs=1",
  });
  assert.equal(plan.isHls, true);
  assert.equal(plan.isDirect, false);
  assert.ok(!plan.primaryUrl.includes("directSegs=1"));
  assert.ok(plan.primaryUrl.startsWith("/api/anime/hls-proxy?"));
});

test("VPS-only sites (sanime, nova_tg) always route through VPS proxy", () => {
  const saPlan = buildWebPlaybackCandidates({
    site: "sanime",
    directType: "mp4",
    url: "https://server.sanime.net/Video3/3144/1.mp4",
  });
  assert.equal(saPlan.isDirect, false);
  assert.ok(saPlan.primaryUrl.startsWith("/api/anime/video-proxy?"));

  const tgPlan = buildWebPlaybackCandidates({
    site: "nova_tg",
    deliveryMode: "vps-vip",
    directUrl: "/api/tg-stream/abc123",
  });
  assert.equal(tgPlan.primaryUrl, "/api/tg-stream/abc123");
  assert.equal(tgPlan.isDirect, false);
});

test("expandWebPlaybackCandidates chains all mirror candidates and their VPS proxy fallbacks in order", () => {
  const urls = expandWebPlaybackCandidates([
    { site: "animewitcher", directUrl: "https://pixeldrain.com/api/file/fizmS64J", directType: "mp4" },
    { site: "animewitcher", directUrl: "https://download1523.mediafire.com/abc/ep1.mp4", directType: "mp4" },
  ]);
  assert.equal(urls.length, 3);
  assert.ok(urls[0].startsWith("/api/anime/video-proxy?"));
  assert.equal(urls[1], "https://download1523.mediafire.com/abc/ep1.mp4");
  assert.ok(urls[2].startsWith("/api/anime/video-proxy?"));
});

test("Referer/CORS-locked HLS CDNs (krussdomi, nexabloom, mewstream) route immediately via VPS hls-proxy with authoritative Referer", () => {
  const kwUrl = "https://hls.krussdomi.com/manifest/abc123/master.m3u8";
  const mpUrl = "https://fetch.nexabloom.top/v2/stream/xyz789";
  const mwUrl = "https://cdn.mewstream.buzz/hls/ep9/master.m3u8";

  for (const u of [kwUrl, mpUrl, mwUrl]) {
    assert.equal(isBrowserDirectMediaUrl(u), false, u + " must NOT be browser-direct");
    assert.equal(isBrowserNonIframeMediaUrl(u), true, u + " must still be recognized as non-iframe media");
  }

  const kwPlan = buildWebPlaybackCandidates({
    site: "kawaii",
    directType: "hls",
    directUrl: kwUrl,
    headers: { Referer: "https://kaa.lt/" },
  });
  assert.equal(kwPlan.isDirect, false);
  assert.equal(kwPlan.isHls, true);
  assert.ok(kwPlan.primaryUrl.startsWith("/api/anime/hls-proxy?"));
  assert.ok(kwPlan.primaryUrl.includes(encodeURIComponent("https://krussdomi.com/")));

  const mpPlan = buildWebPlaybackCandidates({
    site: "megaplay",
    directType: "hls",
    directUrl: mpUrl,
    headers: { Referer: "https://megaplay.buzz/" },
  });
  assert.equal(mpPlan.isDirect, false);
  assert.equal(mpPlan.isHls, true);
  assert.ok(mpPlan.primaryUrl.startsWith("/api/anime/hls-proxy?"));
  assert.ok(mpPlan.primaryUrl.includes(encodeURIComponent("https://megaplay.buzz/")));

  const mwPlan = buildWebPlaybackCandidates({
    site: "kawaii",
    directType: "hls",
    directUrl: mwUrl,
    headers: { Referer: "https://kawaiianime.cc/" },
  });
  assert.equal(mwPlan.isDirect, false);
  assert.equal(mwPlan.isHls, true);
  assert.ok(mwPlan.primaryUrl.startsWith("/api/anime/hls-proxy?"));
  assert.ok(mwPlan.primaryUrl.includes(encodeURIComponent("https://megaplay.buzz/")));
});
