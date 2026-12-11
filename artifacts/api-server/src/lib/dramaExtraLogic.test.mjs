import test from "node:test";
import assert from "node:assert/strict";
import {
  dramaTitleMatches,
  extractEseekEmbedUrls,
  findAlooyEpisodeLink,
  findExactEpisodeLink,
  isValidDramaMediaCandidate,
  parseAlooySearchResults,
} from "./dramaExtraLogic.mjs";

test("strict title matching accepts exact work, rejects spin-off", () => {
  assert.ok(dramaTitleMatches("مسلسل الطائر الرفراف", ["طائر الرفراف"]));
  assert.ok(dramaTitleMatches("الاسيرة مدبلج", ["الأسيرة"]));
  assert.ok(!dramaTitleMatches("ملكة الجنوب", ["ملكة الدموع"]));
  assert.ok(!dramaTitleMatches("Squid Game The Challenge", ["Squid Game"]));
});

test("exact episode link never matches ep 101 for ep 1", () => {
  const html = `
    <a href="https://qeseh.net/clarus/yali-capkini-episode-101/" title="الحلقة 101">101</a>
    <a href="https://qeseh.net/clarus/yali-capkini-episode-1/" title="مسلسل الطائر الرفراف الحلقة 1">1</a>`;
  assert.equal(
    findExactEpisodeLink(html, "https://qeseh.net", 1, 1),
    "https://qeseh.net/clarus/yali-capkini-episode-1/",
  );
  assert.equal(findExactEpisodeLink(html, "https://qeseh.net", 1, 2), "");
});

test("eseek post payload maps known servers to embeds, skips dailymotion", () => {
  const payload = Buffer.from(JSON.stringify({
    servers: [
      { name: "Arab HD", id: "abc123" },
      { name: "dailymotion", id: "xyz" },
      { name: "Red HD", id: "def456" },
    ],
  })).toString("base64");
  const urls = extractEseekEmbedUrls(`<a href="https://qeseh.net/watch/?post=${encodeURIComponent(payload)}">شاهد</a>`);
  assert.deepEqual(urls, [
    "https://arabhd.onl/embed-abc123.html",
    "https://iplayerhls.com/e/def456",
  ]);
});

test("alooy exact season+episode, no fallback to newer season", () => {
  const html = `
    <div class="season"><div class="movie-heading">الموسم الاول</div>
      <a href="https://ch.alooy-tv.xyz/watch/x.html?key=a1" class="btn-ep">Ep#1</a>
      <a href="https://ch.alooy-tv.xyz/watch/x.html?key=a2" class="btn-ep">Ep#2</a></div>
    <div class="season"><div class="movie-heading">الموسم الثاني</div>
      <a href="https://ch.alooy-tv.xyz/watch/x.html?key=b1" class="btn-ep">Ep#1</a></div>`;
  assert.ok(findAlooyEpisodeLink(html, "https://ch.alooy-tv.xyz", 1, 1).includes("key=a1"));
  assert.ok(findAlooyEpisodeLink(html, "https://ch.alooy-tv.xyz", 2, 1).includes("key=b1"));
  assert.equal(findAlooyEpisodeLink(html, "https://ch.alooy-tv.xyz", 3, 1), "");
  assert.equal(findAlooyEpisodeLink(html, "https://ch.alooy-tv.xyz", 1, 9), "");
});

test("alooy search parse + media validation rejects jpg/tiny/audio", () => {
  const html = `<div class="movie-title"><h3><a href="https://ch.alooy-tv.xyz/watch/q.html">الاسيرة مدبلج</a></h3></div>`;
  assert.deepEqual(parseAlooySearchResults(html, "https://ch.alooy-tv.xyz"), [
    { url: "https://ch.alooy-tv.xyz/watch/q.html", title: "الاسيرة مدبلج" },
  ]);
  assert.ok(!isValidDramaMediaCandidate("https://cdn.example/poster.jpg", "image/jpeg", 9000000));
  assert.ok(!isValidDramaMediaCandidate("https://cdn.example/ep.mp4", "video/mp4", 500000));
  assert.ok(!isValidDramaMediaCandidate("https://cdn.example/song.mp3", "audio/mpeg", 9000000));
  assert.ok(isValidDramaMediaCandidate("https://cdn.example/ep.mp4", "video/mp4", 148000000));
  assert.ok(isValidDramaMediaCandidate("https://cdn.example/master.m3u8", "application/vnd.apple.mpegurl", 0));
});
