import assert from "node:assert";
import { zeroLayerReject, isSignedUrlExpired, unwrapProxyForProbe, firstHlsUri, hostScore, sortVerified } from "./serverHealthLogic.mjs";

assert.equal(zeroLayerReject({ url: "https://vidmoly.to/embed-x.html" }), "dead_host");
assert.equal(zeroLayerReject({ url: "https://cdn.example.com/v.mp4?exp=1000000000" }), "expired");
assert.equal(zeroLayerReject({ url: "https://cdn.example.com/v.mp4" }), null);
assert.equal(zeroLayerReject({ url: "https://cdn.example.com/page.html" }), "html_page");
assert.equal(isSignedUrlExpired("https://x.test/v?expires=9999999999"), false);
const un = unwrapProxyForProbe("https://api.test/api/anime/hls-proxy?url=" + encodeURIComponent("https://cdn.test/a.m3u8") + "&ref=" + encodeURIComponent("https://ref.test/"));
assert.equal(un.url, "https://cdn.test/a.m3u8");
assert.equal(un.headers.Referer, "https://ref.test/");
assert.equal(firstHlsUri("#EXTM3U\n#EXT-X-STREAM-INF:B=1\n720/index.m3u8\n", "https://cdn.test/master.m3u8"), "https://cdn.test/720/index.m3u8");
assert.equal(firstHlsUri("<html>no</html>", "https://cdn.test/"), null);
assert.ok(hostScore({ ok: 9, fail: 1, avgMs: 300 }) > hostScore({ ok: 1, fail: 9, avgMs: 300 }));
const sorted = sortVerified([{ healthScore: 1, verifiedMs: 100, quality: "1080p" }, { healthScore: 5, verifiedMs: 900, quality: "720p" }]);
assert.equal(sorted[0].healthScore, 5);
console.log("serverHealthLogic: all tests passed");
