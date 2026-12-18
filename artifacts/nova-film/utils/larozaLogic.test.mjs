import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeHtmlEntities,
  normalizeArabicTitle,
  extractEpisodeNumber,
  parseLarozaCategoryItems,
  groupLarozaEpisodesToShows,
  parseLarozaMetaRefreshVid,
  parseLarozaVideoDetail,
  parseLarozaPlayServers,
  buildPlayerUrlCandidates,
  unpackDeanEdwardsPacker,
  extractMediaStreamsFromHostHtml,
  isAnimeExcludedSlug,
  matchLarozaSearchCandidate,
  larozaVidToSyntheticId,
} from "./larozaLogic.mjs";

test("decodeHtmlEntities and normalizeArabicTitle handle entities and alef/taa normalization", () => {
  assert.equal(decodeHtmlEntities("A &amp; B &#039;C&#039; &quot;D&quot;"), "A & B 'C' \"D\"");
  assert.equal(normalizeArabicTitle("أهلاً وَسَهلاً ١٢٣"), "اهلا وسهلا 123");
});

test("extractEpisodeNumber handles digits, ordinals, and movie titles with الاخيرة", () => {
  assert.equal(extractEpisodeNumber("مسلسل بدر الحلقة 12"), 12);
  assert.equal(extractEpisodeNumber("مسلسل بدر الحلقة الأولى"), 1);
  assert.equal(extractEpisodeNumber("مسلسل بدر الحلقة الثالثة"), 3);
  assert.equal(extractEpisodeNumber("مسلسل بدر الحلقة الأخيرة"), 9999);
  assert.equal(extractEpisodeNumber("فيلم الرحلة الأخيرة 2025"), null);
});

test("parseLarozaCategoryItems and groupLarozaEpisodesToShows group episodes properly", () => {
  const html = `
    <ul class="pm-ul-browse-videos">
      <li class="col-xs-6">
        <a href="video.php?vid=abc111" title="مشاهدة مسلسل عروق الملح الحلقة 12">
          <img data-original-thumbnail="/thumbs/1.jpg" />
        </a>
        <span class="pm-label-duration">42:10</span>
      </li>
      <li class="col-xs-6">
        <a href="video.php?vid=abc112" title="مشاهدة مسلسل عروق الملح الحلقة 11">
          <img src="https://laroza.now/thumbs/2.jpg" />
        </a>
      </li>
    </ul>
  `;
  const items = parseLarozaCategoryItems(html, "https://laroza.now", "arabic-series46");
  assert.equal(items.length, 2);
  assert.equal(items[0].vid, "abc111");
  assert.equal(items[0].episodeNumber, 12);
  assert.equal(items[0].poster, "https://laroza.now/thumbs/1.jpg");
  assert.ok(items[0].syntheticId <= -100_000_000);
  const grouped = groupLarozaEpisodesToShows(items, "arabic-series46");
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].episodeCount, 2);
  assert.equal(grouped[0].vid, "abc111");
});

test("parseLarozaMetaRefreshVid and parseLarozaVideoDetail follow meta refresh and related eps", () => {
  const redirectHtml = `<META HTTP-EQUIV="Refresh" CONTENT="0;URL=https://laroza1.asia/video.php?vid=Y5xKodoHY">`;
  assert.equal(parseLarozaMetaRefreshVid(redirectHtml), "Y5xKodoHY");

  const detailHtml = `
    <title>مشاهدة كرتون بدر الحلقة 4</title>
    <meta property="og:image" content="https://laroza.now/poster.jpg" />
    <meta property="og:description" content="وصف المسلسل" />
    <iframe src="https://laroza.now/embed.php?vid=ep4vid"></iframe>
    <a href="video.php?vid=ep3vid" title="كرتون بدر الحلقة 3"></a>
    <a href="video.php?vid=ep5vid" title="كرتون بدر الحلقة 5"></a>
  `;
  const detail = parseLarozaVideoDetail(detailHtml, "ep4vid", "https://laroza.now");
  assert.ok(detail);
  assert.equal(detail.episodeNumber, 4);
  assert.equal(detail.related.length, 2);
});

test("parseLarozaPlayServers prioritizes working hosts and skips broken hosts", () => {
  const playHtml = `
    <button data-embed-url="https://dsvplay.com/e/bad"></button>
    <button data-embed-url="https://vk.com/video_ext.php?oid=1&amp;id=2"></button>
    <button data-embed-url="https://okhd.site/embed-xyz.html"></button>
    <button data-embed-url="https://mixdrop.top/e/abc"></button>
  `;
  const servers = parseLarozaPlayServers(playHtml, "https://laroza.now");
  assert.equal(servers.length, 3);
  assert.equal(servers[0].code, "OK");
  assert.equal(servers[1].code, "MX");
  assert.equal(servers[2].code, "VK");
  assert.equal(servers[2].embedUrl, "https://vk.com/video_ext.php?oid=1&id=2");
});

test("buildPlayerUrlCandidates normalizes duplicate embed-embed paths", () => {
  const cands = buildPlayerUrlCandidates("https://vidoba.org/embed-embed-abc123.html");
  assert.deepEqual(cands, [
    "https://vidoba.org/embed-abc123.html",
    "https://vidoba.org/embed-embed-abc123.html",
    "https://vidoba.org/abc123.html",
  ]);
});

test("unpackDeanEdwardsPacker and extractMediaStreamsFromHostHtml extract hls and protocol-relative mp4", () => {
  const packed = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0="1://2.3/4/5.6";',7,7,'src|https|okhd|site|hls|master|m3u8'.split('|'),0,{}))`;
  const unpacked = unpackDeanEdwardsPacker(packed);
  assert.ok(unpacked.includes("https://okhd.site/hls/master.m3u8"));
  const streams = extractMediaStreamsFromHostHtml(packed, "https://okhd.site/embed-1.html");
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, "https://okhd.site/hls/master.m3u8");
  assert.equal(streams[0].type, "hls");
  assert.equal(streams[0].headers.Referer, "https://okhd.site/");

  const mixdropHtml = `<script>MDCore.wurl="//s-delivery12.mxcontent.net/v2/abc123.mp4?s=1";</script>`;
  const mxStreams = extractMediaStreamsFromHostHtml(mixdropHtml, "https://mixdrop.top/e/abc");
  assert.equal(mxStreams.length, 1);
  assert.equal(mxStreams[0].url, "https://s-delivery12.mxcontent.net/v2/abc123.mp4?s=1");
  assert.equal(mxStreams[0].type, "mp4");
});

test("isAnimeExcludedSlug and matchLarozaSearchCandidate filter anime and match movies/series", () => {
  assert.equal(isAnimeExcludedSlug("6-anime-series"), true);
  assert.equal(isAnimeExcludedSlug("arabic-series46"), false);

  const cands = [
    {
      vid: "m1",
      syntheticId: larozaVidToSyntheticId("m1"),
      title: "فيلم موانا 2 2024 مترجم",
      seriesKey: "موانا 2 2024",
      section: "all_movies_13",
      episodeNumber: null,
      year: 2024,
      isMovie: true,
    },
    {
      vid: "a1",
      syntheticId: larozaVidToSyntheticId("a1"),
      title: "انمي موانا الحلقة 1",
      seriesKey: "موانا",
      section: "6-anime-series",
      episodeNumber: 1,
      year: 2024,
      isMovie: false,
    },
  ];
  const hit = matchLarozaSearchCandidate(cands, {
    tmdbType: "movie",
    titleAr: "موانا 2",
    year: 2024,
  });
  assert.equal(hit?.vid, "m1");
});
