import test from "node:test";
import assert from "node:assert/strict";
import {
  isSafePublicMediaUrl,
  parseBatchCommand,
  parseLeechCommand,
  parseImportCommand,
  detectImplicitAutoCommand,
  classifyPhotoCaptionAction,
  isUsableImportCandidateUrl,
  selectImportCandidates,
  extractCandidateEpisodeLinksFromHtml,
  extractDirectMediaFromEpisodeHtml,
  extractDirectMediaCandidatesFromEpisodeHtml,
  validateEpisodeMediaProbe,
  classifyPullErrorArabic,
  formatReplacementAlertMessage,
  buildReplacementInlineKeyboard,
} from "./telegramAutoUploaderLogic.mjs";

test("isSafePublicMediaUrl allows public HTTPS and blocks localhost/private IPs/non-http", () => {
  assert.equal(isSafePublicMediaUrl("https://cdn.example.com/ep1.mp4"), true);
  assert.equal(isSafePublicMediaUrl("http://127.0.0.1:5000/api/secret"), false);
  assert.equal(isSafePublicMediaUrl("http://localhost/admin"), false);
  assert.equal(isSafePublicMediaUrl("http://192.168.1.5/video.mp4"), false);
  assert.equal(isSafePublicMediaUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isSafePublicMediaUrl("file:///etc/passwd"), false);
});

test("parseBatchCommand parses pipe syntax, Arabic digits, and rejects missing section/suspicious title", () => {
  const ok = parseBatchCommand("/دفعة #سبيستون | دري لاند | م1 | 720p | من ٢");
  assert.equal(ok.ok, true);
  assert.equal(ok.session.section, "spacetoon");
  assert.equal(ok.session.title, "دري لاند");
  assert.equal(ok.session.season, 1);
  assert.equal(ok.session.nextEpisode, 2);
  assert.equal(ok.session.quality, "720p");
  assert.equal(ok.session.audioLang, "dub_ar");

  const badTitle = parseBatchCommand("/batch #سبيستون | تم | من 1");
  assert.equal(badTitle.ok, false);

  const noSection = parseBatchCommand("/batch دري لاند | من 2");
  assert.equal(noSection.ok, false);
});

test("parseLeechCommand parses sequential & explicitly numbered URLs and strips private URLs", () => {
  const res = parseLeechCommand(
    "/سحب #سبيستون | دري لاند | م1 | 720p | من 2\n" +
    "https://cdn.example.com/ep2.mp4\n" +
    "5: https://cdn.example.com/ep5.mp4\n" +
    "http://127.0.0.1/bad.mp4"
  );
  assert.equal(res.ok, true);
  assert.equal(res.job.section, "spacetoon");
  assert.equal(res.job.title, "دري لاند");
  assert.equal(res.job.items.length, 2);
  assert.equal(res.job.items[0].episodeNumber, 2);
  assert.equal(res.job.items[1].episodeNumber, 5);
  assert.equal(res.job.skippedInvalidCount, 1);
});

test("parseImportCommand parses built-in source range and external series URL", () => {
  const builtin = parseImportCommand("/استيراد #سبيستون | دري لاند | من 1 الى 10");
  assert.equal(builtin.ok, true);
  assert.equal(builtin.request.section, "spacetoon");
  assert.equal(builtin.request.title, "دري لاند");
  assert.equal(builtin.request.fromEp, 1);
  assert.equal(builtin.request.toEp, 10);
  assert.equal(builtin.request.sourceUrl, null);

  const ext = parseImportCommand("/import #كرتون | بن 10 | https://example.com/ben10 | 3-8");
  assert.equal(ext.ok, true);
  assert.equal(ext.request.section, "cartoon");
  assert.equal(ext.request.sourceUrl, "https://example.com/ben10");
  assert.equal(ext.request.fromEp, 3);
  assert.equal(ext.request.toEp, 8);
});

test("extractCandidateEpisodeLinksFromHtml finds numbered episode links and direct MP4/host links", () => {
  const html = `
    <a href="/watch/ep-2">الحلقة 2</a>
    <a href="/watch/ep-1">الحلقة 1</a>
    <a href="/about">عن الموقع</a>
  `;
  const links = extractCandidateEpisodeLinksFromHtml(html, "https://example.com/show");
  assert.equal(links.length, 2);
  assert.equal(links[0].episodeNumber, 1);
  assert.equal(links[0].url, "https://example.com/watch/ep-1");
  assert.equal(links[1].episodeNumber, 2);
});

test("classifyPullErrorArabic & replacement alert produce clear Arabic messages and valid callback_data", () => {
  assert.match(classifyPullErrorArabic("HTTP 403 Cloudflare challenge"), /Cloudflare/);
  assert.match(classifyPullErrorArabic("404 Not Found"), /404/);
  const msg = formatReplacementAlertMessage(
    { section: "spacetoon", title: "دري لاند", season_number: 1, episode_number: 3, source_url: "https://bad.example/ep3" },
    classifyPullErrorArabic("403"),
    4
  );
  assert.match(msg, /فشل السحب/);
  assert.match(msg, /رابطاً بديلاً/);
  const kb = buildReplacementInlineKeyboard(42);
  for (const row of kb.inline_keyboard) {
    for (const btn of row) {
      assert.ok(Buffer.byteLength(btn.callback_data, "utf8") <= 64);
    }
  }
});

test("supports mobile newline format without /import prefix and 'الي' spelling + arabic-toons #sets HTML extraction", () => {
  const userMsg = [
    "#سبيستون",
    "دري لاند",
    "من 5 الي 37",
    "https://www.arabic-toons.com/driland-1437356611-anime-streaming.html",
  ].join("\n");

  assert.equal(detectImplicitAutoCommand(userMsg), "import");

  const imp = parseImportCommand("/استيراد " + userMsg);
  assert.equal(imp.ok, true);
  assert.equal(imp.request.section, "spacetoon");
  assert.equal(imp.request.title, "دري لاند");
  assert.equal(imp.request.fromEp, 5);
  assert.equal(imp.request.toEp, 37);
  assert.equal(imp.request.sourceUrl, "https://www.arabic-toons.com/driland-1437356611-anime-streaming.html");

  const leechMsg = "#سبيستون\nدري لاند\nمن 2\nhttps://example.com/ep2.mp4";
  assert.equal(detectImplicitAutoCommand(leechMsg), "leech");

  const sampleSeriesHtml = `
    <a href="driland-1437356611-9504.html#sets">الحلقة 2</a>
    <a href="driland-1437356611-9503.html#sets"><div>1</div><span>الحلقة 1</span></a>
    <a href="driland-1437356611-9504.html#sets"><div>2</div><span>الحلقة 2</span></a>
    <a href="driland-1437356611-9507.html#sets"><div>5</div><span>الحلقة 5</span></a>
  `;
  const eps = extractCandidateEpisodeLinksFromHtml(
    sampleSeriesHtml,
    "https://www.arabic-toons.com/driland-1437356611-anime-streaming.html"
  );
  assert.equal(eps.length, 3);
  assert.deepEqual(
    eps.map((e) => [e.episodeNumber, e.url]),
    [
      [1, "https://www.arabic-toons.com/driland-1437356611-9503.html"],
      [2, "https://www.arabic-toons.com/driland-1437356611-9504.html"],
      [5, "https://www.arabic-toons.com/driland-1437356611-9507.html"],
    ]
  );

  const epHtml = `<video><source src="https://stream.foupix.com:8443/animeios_4/1437356611/driland_05.mp4?tkn=abc&amp;ua=123" type="video/mp4"></video>`;
  const media = extractDirectMediaFromEpisodeHtml(epHtml, "https://www.arabic-toons.com/driland-1437356611-9507.html");
  assert.equal(media?.kind, "mp4");
  assert.equal(media?.url, "https://stream.foupix.com:8443/animeios_4/1437356611/driland_05.mp4?tkn=abc&ua=123");
});

test("parseImportCommand preserves #gsc.tab=0 inside URL without polluting title", () => {
  const res = parseImportCommand(
    "/استيراد #كرتون_مدبلج1 | المنقذ والاليات الموسم الاول | https://watch-web1.stardima.de/watch/tvshows/martial-mecha-sega-cartoon-arabic-mbc3/#gsc.tab=0 | من 1 الى 33"
  );
  assert.equal(res.ok, true);
  assert.equal(res.request.title, "المنقذ والاليات الموسم الاول");
  assert.equal(
    res.request.sourceUrl,
    "https://watch-web1.stardima.de/watch/tvshows/martial-mecha-sega-cartoon-arabic-mbc3/#gsc.tab=0"
  );
  assert.equal(res.request.fromEp, 1);
  assert.equal(res.request.toEp, 33);
});

test("parseImportCommand parses multi-word #كرتون مدبلج 2 hashtag into cartoon2", () => {
  const res = parseImportCommand(
    "/استيراد #كرتون مدبلج 2 | المنقذ والاليات الموسم الاول | https://stardima-57.stardima.de/watch/episodes/ep1/#gsc.tab=0 | من 1 الي 33"
  );
  assert.equal(res.ok, true);
  assert.equal(res.request.section, "cartoon2");
  assert.equal(res.request.title, "المنقذ والاليات الموسم الاول");
  assert.equal(res.request.fromEp, 1);
  assert.equal(res.request.toEp, 33);
});

test("strict gate rejects songs/audio/short clips and accepts a real episode", () => {
  // The exact fake from production: 0.5 MB, 22 s, labelled 720p.
  assert.equal(validateEpisodeMediaProbe({ size: 523004, duration: 22, width: 1280, height: 720, hasVideo: true, videoCodec: "h264", fps: 25 }, "cartoon").ok, false);
  // Pure audio renamed .mp4: no video stream at all.
  assert.equal(validateEpisodeMediaProbe({ size: 523004, duration: 22, width: 0, height: 0, hasVideo: false, videoCodec: "", fps: 0 }, "cartoon").error, "fake_media_no_video_stream");
  // Long but tiny: not a real episode bitrate.
  assert.equal(validateEpisodeMediaProbe({ size: 1024 * 1024, duration: 1300, width: 720, height: 480, hasVideo: true, videoCodec: "h264", fps: 25 }, "cartoon").ok, false);
  // Real episode from production: 79 MB, 21:22, 480p.
  assert.equal(validateEpisodeMediaProbe({ size: 83188360, duration: 1282, width: 720, height: 480, hasVideo: true, videoCodec: "h264", fps: 25 }, "cartoon").ok, true);
});

test("candidate extraction skips song/intro media and returns alternatives", () => {
  const html = `<a href="https://cdn.example.com/theme-song.mp4">song</a>
    <video src="https://cdn.example.com/ep4.mp4"></video>
    <source src="https://cdn.example.com/ep4-alt.m3u8">`;
  const cands = extractDirectMediaCandidatesFromEpisodeHtml(html, "https://example.com/ep4.html");
  assert.ok(cands.length >= 2);
  assert.ok(!cands.some((c) => /song/.test(c.url)));
});

test("photo caption import command wins over OCR; no caption still OCRs", () => {
  const caption = "/استيراد #كرتون مدبلج 2 | كونان الفيلم 14 | https://cartoony.net/watch/1070 | من 1 الى 1";
  assert.deepEqual(classifyPhotoCaptionAction(caption), { kind: "command", command: "import", shouldOcr: false });
  const parsed = parseImportCommand(caption);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.request.section, "cartoon2");
  assert.equal(parsed.request.title, "كونان الفيلم 14");
  assert.equal(parsed.request.sourceUrl, "https://cartoony.net/watch/1070");
  assert.equal(parsed.request.fromEp, 1);
  assert.equal(parsed.request.toEp, 1);
  assert.equal(classifyPhotoCaptionAction("").shouldOcr, true);
  assert.equal(classifyPhotoCaptionAction("بوستر كونان").shouldOcr, false);
  assert.equal(classifyPhotoCaptionAction("https://example.com/watch/1").shouldOcr, false);
  assert.equal(classifyPhotoCaptionAction("#كرتون مدبلج 2 | كونان الفيلم 16 | https://vid.mycima.cc/play.php?vid=b397e2e49 | من 1 الى 1").command, "import");
});

test("text import command keeps the exact user link (Conan 16)", () => {
  const parsed = parseImportCommand("/استيراد #كرتون مدبلج 2 | كونان الفيلم 16 | https://vid.mycima.cc/play.php?vid=b397e2e49 | من 1 الي 1");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.request.sourceUrl, "https://vid.mycima.cc/play.php?vid=b397e2e49");
});

test("junk scraped links never replace the sent episode page", () => {
  assert.equal(isUsableImportCandidateUrl("https://vidspeeds.org/?design=2"), false);
  assert.equal(isUsableImportCandidateUrl("https://www.cloudflare.com/5xx-error-landing"), false);
  assert.equal(isUsableImportCandidateUrl("https://cartoony.net/watch/1070"), true);
  const picked = selectImportCandidates(
    [{ url: "https://www.cloudflare.com/5xx-error-landing", episodeNumber: 1 }],
    "https://cartoony.net/watch/1070", 1, 1
  );
  assert.deepEqual(picked, [{ episodeNumber: 1, url: "https://cartoony.net/watch/1070" }]);
  const picked16 = selectImportCandidates(
    [{ url: "https://vidspeeds.org/?design=2", episodeNumber: 1 }],
    "https://vid.mycima.cc/play.php?vid=b397e2e49", 1, 1
  );
  assert.deepEqual(picked16, [{ episodeNumber: 1, url: "https://vid.mycima.cc/play.php?vid=b397e2e49" }]);
  const real = selectImportCandidates(
    [{ url: "https://example.com/watch/ep-2", episodeNumber: 2 }, { url: "https://example.com/watch/ep-1", episodeNumber: 1 }],
    "https://example.com/show", 1, 2
  );
  assert.equal(real.length, 2);
  assert.deepEqual(selectImportCandidates([], "https://example.com/show", 1, 10), []);
});
