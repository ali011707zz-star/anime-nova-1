import test from "node:test";
import assert from "node:assert/strict";
import {
  stripSeasonAndNoiseForPoster,
  buildPosterSearchQueries,
  scorePosterTitleMatch,
  extractBestPosterFromHtml,
  extractParentShowUrlFromHtml,
  normalizeResolvedPosterUrl,
} from "./telegramPosterLogic.mjs";

test("stripSeasonAndNoiseForPoster cleans Arabic & English season suffixes", () => {
  assert.equal(stripSeasonAndNoiseForPoster("المنقذ والاليات الموسم الاول"), "المنقذ والاليات");
  assert.equal(stripSeasonAndNoiseForPoster("بن 10 الموسم الثاني مدبلج عربي"), "بن 10");
  assert.equal(stripSeasonAndNoiseForPoster("بيدا بول الموسمالثاني"), "بيدا بول");
  assert.equal(stripSeasonAndNoiseForPoster("Attack on Titan Season 4"), "Attack on Titan");
});

test("scorePosterTitleMatch matches normalized Arabic alef variants cleanly", () => {
  const score = scorePosterTitleMatch("المنقذ والاليات الموسم الاول", "المنقذ والآليات");
  assert.ok(score >= 95, `expected >= 95, got ${score}`);

  const mismatch = scorePosterTitleMatch("المنقذ والاليات", "باربي وستايسي المنقذتان");
  assert.equal(mismatch, 0);
});

test("buildPosterSearchQueries generates stripped query before raw query", () => {
  const qs = buildPosterSearchQueries("المنقذ والاليات الموسم الاول");
  assert.equal(qs[0], "المنقذ والاليات");
  assert.ok(qs.includes("المنقذ والاليات الموسم الاول"));
});

test("extractBestPosterFromHtml skips StarDima decoy backdrops and picks real poster", () => {
  const html = `
    <meta property='og:image' content='https://image.tmdb.org/t/p/w780/cMGOryk4dVMUjpl9sXhdVcc9Gpi.jpg'/>
    <meta property="og:image" content="https://watch-web1.stardima.de/watch/wp-content/uploads/2021/12/bGo0Z31j9KgoqfM221iNEZm2W2.webp" />
    <meta property="og:image:secure_url" content="https://watch-web1.stardima.de/watch/wp-content/uploads/2021/12/bGo0Z31j9KgoqfM221iNEZm2W2.webp" />
    <div class="poster"><img src="https://watch-web1.stardima.de/watch/wp-content/uploads/2021/12/bGo0Z31j9KgoqfM221iNEZm2W2.webp"></div>
  `;
  assert.equal(
    extractBestPosterFromHtml(html, "https://stardima-57.stardima.de/watch/tvshows/martial/"),
    "https://watch-web1.stardima.de/watch/wp-content/uploads/2021/12/bGo0Z31j9KgoqfM221iNEZm2W2.webp"
  );
});

test("extractParentShowUrlFromHtml finds DooPlay ALL episodes parent link", () => {
  const html = `<div class="item"><a href="https://watch-web1.stardima.de/watch/tvshows/martial-mecha-sega-cartoon-arabic-mbc3/"><i class="fas fa-bars"></i> <span>ALL</span></a></div>`;
  assert.equal(
    extractParentShowUrlFromHtml(html, "https://stardima-57.stardima.de/watch/episodes/ep1/"),
    "https://watch-web1.stardima.de/watch/tvshows/martial-mecha-sega-cartoon-arabic-mbc3/"
  );
});

test("normalizeResolvedPosterUrl proxies TMDB posters through public endpoint", () => {
  assert.equal(
    normalizeResolvedPosterUrl("https://image.tmdb.org/t/p/w500/phiBow4qRAu0U6rsnEI58aTIHoK.jpg"),
    "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/phiBow4qRAu0U6rsnEI58aTIHoK.jpg"
  );
  assert.equal(normalizeResolvedPosterUrl("https://anime-nova.top/favicon.ico"), null);
});
