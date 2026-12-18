import test from "node:test";
import assert from "node:assert/strict";
import {
  akwamTitleMatches,
  containsExactTitlePhrase,
  extractAkwamWatchUrls,
  dramaTitleMatches,
  extractDataServerEmbeds,
  extractEseekEmbedUrls,
  findAlooyEpisodeLink,
  findExactEpisodeLink,
  isValidDramaMediaCandidate,
  parseAkwamSearchResults,
  parseAlooySearchResults,
  isProvenDeadEmbed,
  parseAsia2TvCandidates,
  extractAkwamWatchItems,
  prioritizeAsia2TvEmbeds,
  rankAlooyCandidates,
  unwrapThirdPartyProxyUrl,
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


test("asia2tv exact phrase, slug candidates, data-server embeds", () => {
  assert.ok(containsExactTitlePhrase("صفقتي مع الشيطان My Demon حلقات كاملة مترجمة", ["شيطاني", "My Demon"]));
  assert.ok(containsExactTitlePhrase("ملكة الدموع Queen of Tears حلقات كاملة", ["ملكة الدموع"]));
  assert.ok(!containsExactTitlePhrase("ملكة الجنوب Queen of the South", ["Queen of Tears"]));
  assert.ok(!containsExactTitlePhrase("Squid Game The Challenge", ["Game Squid"]));
  const html = `<a href="https://ww1.asia2tv.pw/category/asian-drama/korean/"><img></a>
    <a href="https://ww1.asia2tv.pw/%D9%85%D9%84%D9%83%D8%A9-%D8%A7%D9%84%D8%AF%D9%85%D9%88%D8%B9/"><img></a>
    <a href="https://ww1.asia2tv.pw/%D9%85%D9%84%D9%83%D8%A9-%D8%A7%D9%84%D8%AF%D9%85%D9%88%D8%B9/"><img></a>`;
  const cands = parseAsia2TvCandidates(html, "https://ww1.asia2tv.pw/");
  assert.equal(cands.length, 1);
  assert.equal(cands[0].title, "ملكة الدموع");
  const ep = `<li data-server="https://www.ok.ru/videoembed/123">Okru</li>
    <li data-server="https://vidmoly.to/embed-abc.html">Vidmoly</li>
    <li data-server="https://www.ok.ru/videoembed/123">dup</li>`;
  assert.deepEqual(extractDataServerEmbeds(ep), [
    "https://www.ok.ru/videoembed/123",
    "https://vidmoly.to/embed-abc.html",
  ]);
});


test("akwam strict season, rejects dubbed and newer season", () => {
  assert.ok(akwamTitleMatches("My Demon الموسم الاول", ["شيطاني", "My Demon"], 1));
  assert.ok(akwamTitleMatches("Çukur الجزء الاول", ["الحفرة", "Çukur"], 1));
  assert.ok(!akwamTitleMatches("Squid Game الموسم الثالث", ["Squid Game"], 1));
  assert.ok(!akwamTitleMatches("Squid Game الموسم الاول مدبلج", ["Squid Game"], 1));
  assert.ok(!akwamTitleMatches("Queen of the South الموسم الاول", ["Queen of Tears"], 1));
  assert.ok(!akwamTitleMatches("Goblin", ["Goblin"], 1));
  const html = `<a href="https://akwam.ss/watch/154440/83095/x">مشاهدة</a>
    <a href="https://akwam.ss/watch/154439/83095/x">مشاهدة</a>
    <a href="https://akwam.ss/watch/154440/83095/x">dup</a>`;
  assert.equal(extractAkwamWatchUrls(html, "https://akwam.ss").length, 2);
});

test("proven-dead asia2tv embeds are dropped, inconclusive kept", () => {
  assert.equal(isProvenDeadEmbed(200, "<div>stub</div>", "ok.ru"), true);
  assert.equal(isProvenDeadEmbed(200, '<div data-options="{}">', "www.ok.ru"), false);
  assert.equal(isProvenDeadEmbed(200, "<title>Video not found | DoodStream</title>", "dooood.com"), true);
  assert.equal(isProvenDeadEmbed(404, "not found", "vidhidevip.com"), true);
  assert.equal(isProvenDeadEmbed(0, "", "uptostream.com"), false);
  assert.equal(isProvenDeadEmbed(403, "blocked", "mixdrop.sx"), false);
});

test("alooy candidate ranking prefers season 1 over season 2 sequel", () => {
  const cands = [
    { url: "https://ch.alooy-tv.xyz/watch/s2.html", title: "العتاولة 2" },
    { url: "https://ch.alooy-tv.xyz/watch/s1.html", title: "العتاولة" },
  ];
  const s1 = rankAlooyCandidates(cands, ["العتاولة"], 1);
  assert.equal(s1.length, 1);
  assert.equal(s1[0].title, "العتاولة");
  const s2 = rankAlooyCandidates(cands, ["العتاولة"], 2);
  assert.equal(s2[0].title, "العتاولة 2");
});

test("akwam accepts Arabic season 1 without explicit marker while keeping Goblin strict", () => {
  assert.ok(akwamTitleMatches("العتاولة", ["العتاولة"], 1));
  assert.ok(!akwamTitleMatches("العتاولة 2", ["العتاولة"], 1));
  assert.ok(akwamTitleMatches("العتاولة 2", ["العتاولة"], 2));
});

test("akwam watch items sort highest quality first", () => {
  const html = `
    <div data-quality="3"><a href="https://akwam.ss/watch/100/83/x">480</a></div>
    <div data-quality="5"><a href="https://akwam.ss/watch/200/83/x">1080</a></div>
    <div data-quality="4"><a href="https://akwam.ss/watch/150/83/x">720</a></div>`;
  const items = extractAkwamWatchItems(html, "https://akwam.ss");
  assert.deepEqual(items.map((x) => x.tier), ["1080p FHD", "720p HD", "480p SD"]);
});

test("asia2tv prioritizes reliable hosts and dead embed catches expired iplayerhls", () => {
  assert.equal(
    isProvenDeadEmbed(200, "<div>File is no longer available as it expired or has been deleted.</div>", "iplayerhls.com"),
    true,
  );
  const prioritized = prioritizeAsia2TvEmbeds([
    "https://vk.com/video_ext.php?oid=1",
    "https://randomhost.xyz/e/1",
    "https://uqload.co/embed-abc.html",
    "https://www.ok.ru/videoembed/123",
  ]);
  assert.equal(prioritized[0], "https://www.ok.ru/videoembed/123");
  assert.equal(prioritized[1], "https://uqload.co/embed-abc.html");
  assert.ok(!prioritized.some((u) => u.includes("vk.com")));
});

test("unwrapThirdPartyProxyUrl unwraps workers.dev & m3u8-proxy cleanly", () => {
  assert.equal(
    unwrapThirdPartyProxyUrl("https://myproxy.workers.dev/m3u8-proxy?url=https%3A%2F%2Fcdn.example.com%2Fvideo.m3u8"),
    "https://cdn.example.com/video.m3u8",
  );
  assert.equal(
    unwrapThirdPartyProxyUrl("https://cdn.example.com/direct.mp4"),
    "https://cdn.example.com/direct.mp4",
  );
});

test("akwam /shows search + /show/episode page id is not episode number", () => {
  const search = `<a href="https://akwam.ss/shows/3025/the-voice-kids-الموسم-الرابع">The Voice Kids الموسم الرابع</a>`;
  assert.deepEqual(parseAkwamSearchResults(search, "https://akwam.ss"), [
    { url: "https://akwam.ss/shows/3025/the-voice-kids-%D8%A7%D9%84%D9%85%D9%88%D8%B3%D9%85-%D8%A7%D9%84%D8%B1%D8%A7%D8%A8%D8%B9", title: "the voice kids الموسم الرابع" },
  ]);
  assert.ok(akwamTitleMatches("the voice kids الموسم الرابع", ["The Voice Kids"], 4));
  assert.ok(!akwamTitleMatches("the voice kids الموسم الرابع", ["The Voice Kids"], 3));
  const series = `<a href="https://akwam.ss/show/episode/9661/the-voice-kids-الموسم-الرابع/الحلقة-2">2</a>
    <a href="https://akwam.ss/show/episode/9658/the-voice-kids-الموسم-الرابع/الحلقة-1">1</a>`;
  assert.ok(findExactEpisodeLink(series, "https://akwam.ss", 4, 1).includes("/9658/"));
  assert.equal(findExactEpisodeLink(series, "https://akwam.ss", 3, 1), "");
});
