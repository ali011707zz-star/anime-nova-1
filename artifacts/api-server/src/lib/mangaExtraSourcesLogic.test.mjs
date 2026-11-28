import test from "node:test";
import assert from "node:assert/strict";
import {
  isSafeProxyImageUrl,
  sanitizeSlugSegment,
  stripTeamXThumbnail,
  isAdultOrBlockedManga,
  extractArabicTitleFromAssociatedNames,
  parseTeamXSeriesCards,
  parseTeamXSearchCards,
  parseTeamXLatestBoxes,
  parseTeamXDetailPage,
  parseTeamXChapterImages,
  isMangaTukChapterUnlocked,
  pickLatestUnlockedMangaTukChapter,
  normalizeMangaTukCatalogItem,
  normalizeMangaTukChapters,
  mergeAndDedupeMangaCatalog,
  mergeAndDedupeMangaLatest,
} from "./mangaExtraSourcesLogic.mjs";

test("isSafeProxyImageUrl allows legitimate image CDNs and blocks SSRF targets", () => {
  assert.equal(isSafeProxyImageUrl("https://cdn.olympustaff.com/uploads/manga_1/1/00.webp"), true);
  assert.equal(isSafeProxyImageUrl("https://content.mangatuk.com/series/123/cover.webp"), true);
  assert.equal(isSafeProxyImageUrl("http://127.0.0.1:8080/secret"), false);
  assert.equal(isSafeProxyImageUrl("http://localhost/admin"), false);
  assert.equal(isSafeProxyImageUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isSafeProxyImageUrl("http://10.0.0.5/internal"), false);
  assert.equal(isSafeProxyImageUrl("http://192.168.1.1/router"), false);
  assert.equal(isSafeProxyImageUrl("http://172.16.0.10/private"), false);
  assert.equal(isSafeProxyImageUrl("javascript:alert(1)"), false);
  assert.equal(isSafeProxyImageUrl("data:image/png;base64,abc"), false);
  assert.equal(isSafeProxyImageUrl("https://user:pass@cdn.olympustaff.com/a.jpg"), false);
});

test("sanitizeSlugSegment blocks path traversal and query injection", () => {
  assert.equal(sanitizeSlugSegment("solo-leveling"), "solo-leveling");
  assert.equal(sanitizeSlugSegment("/SMN/"), "SMN");
  assert.equal(sanitizeSlugSegment("../etc/passwd"), "");
  assert.equal(sanitizeSlugSegment("foo/bar"), "");
  assert.equal(sanitizeSlugSegment("foo?bar=1"), "");
});

test("stripTeamXThumbnail promotes thumbnail_ to full-resolution cover", () => {
  assert.equal(
    stripTeamXThumbnail("https://cdn.olympustaff.com/images/manga/thumbnail_abc123.jpg"),
    "https://cdn.olympustaff.com/images/manga/abc123.jpg",
  );
  assert.equal(stripTeamXThumbnail("javascript:alert(1)"), "");
});

test("isAdultOrBlockedManga strictly blocks NSFW, adult, BL, and GL entries", () => {
  assert.equal(isAdultOrBlockedManga({ title: "Solo Leveling", genres: ["أكشن", "خيال"], hasAdultChapters: false }), false);
  assert.equal(isAdultOrBlockedManga({ title: "Safe Title", hasAdultChapters: true }), true);
  assert.equal(isAdultOrBlockedManga({ title: "Safe Title", latestChapter: { isAdult: true } }), true);
  assert.equal(isAdultOrBlockedManga({ title: "Safe Title", genreNames: ["أكشن", "إيتشي"] }), true);
  assert.equal(isAdultOrBlockedManga({ title: "Safe Title", genres: ["BL", "Romance"] }), true);
  assert.equal(isAdultOrBlockedManga({ title: "Safe Title", genres: ["ياوي"] }), true);
  assert.equal(isAdultOrBlockedManga({ title: "My 18+ Story", genres: ["Drama"] }), true);
});

test("extractArabicTitleFromAssociatedNames extracts Arabic line when present", () => {
  assert.equal(
    extractArabicTitleFromAssociatedNames("Solo Leveling\nسولو ليفلينج\n나 혼자만 레벨업", "Solo Leveling"),
    "سولو ليفلينج",
  );
  assert.equal(
    extractArabicTitleFromAssociatedNames("English Only", "Solo Leveling"),
    "",
  );
  assert.equal(
    extractArabicTitleFromAssociatedNames("", "فارس الظلام"),
    "فارس الظلام",
  );
});

test("parseTeamXSeriesCards parses cards, types, statuses, and pagination", () => {
  const html = `<body>
    <div class="listupd">
      <div class="bs"><div class="bsx">
        <a href="https://olympustaff.com/series/surwjg" title="Dungeons &amp; Artifacts">
          <div class="limit">
            <span class="status">مستمرة</span>
            <span class="type">مانهوا كورية</span>
            <img src="https://cdn.olympustaff.com/images/manga/725.png" alt="Dungeons &amp; Artifacts">
          </div>
          <div class="bigor"><div class="tt float-right">Dungeons &amp; Artifacts</div></div>
        </a>
      </div></div>
      <div class="bs"><div class="bsx">
        <a href="https://olympustaff.com/series/one-piece-tx" title="One Piece">
          <div class="limit">
            <span class="status">مكتمل</span>
            <span class="type">مانجا ياباني</span>
            <img src="https://cdn.olympustaff.com/images/manga/op.png">
          </div>
          <div class="bigor"><div class="tt">One Piece</div></div>
        </a>
      </div></div>
    </div>
    <a rel="next" href="https://olympustaff.com/series?page=2">Next</a>
  </body>`;

  const manhwaRes = parseTeamXSeriesCards(html, "manhwa");
  assert.equal(manhwaRes.hasNextPage, true);
  assert.equal(manhwaRes.items.length, 1);
  assert.equal(manhwaRes.items[0].id, "tx--surwjg");
  assert.equal(manhwaRes.items[0].title, "Dungeons & Artifacts");
  assert.equal(manhwaRes.items[0].source, "manhwa");
  assert.equal(manhwaRes.items[0].status, "RELEASING");

  const mangaRes = parseTeamXSeriesCards(html, "manga");
  assert.equal(mangaRes.items.length, 1);
  assert.equal(mangaRes.items[0].id, "tx--one-piece-tx");
  assert.equal(mangaRes.items[0].source, "manga");
  assert.equal(mangaRes.items[0].status, "FINISHED");
});

test("parseTeamXSearchCards extracts tx-card entries and promotes thumbnail poster", () => {
  const html = `<body><div class="tx-grid">
    <a href="https://olympustaff.com/series/SMN" class="tx-card">
      <div class="tx-card-poster">
        <img src="https://cdn.olympustaff.com/images/manga/thumbnail_916.jpeg" alt="Solo Max-Level Newbie">
        <span class="tx-badge">288 فصل</span>
      </div>
      <div class="tx-card-body">
        <h3 class="tx-card-title">Solo Max-Level Newbie</h3>
        <span class="tx-type">مانهوا كورية</span>
      </div>
    </a>
  </div></body>`;

  const items = parseTeamXSearchCards(html, "manhwa");
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "tx--SMN");
  assert.equal(items[0].chapters, 288);
  assert.equal(items[0].poster, "https://cdn.olympustaff.com/images/manga/916.jpeg");
});

test("parseTeamXLatestBoxes skips locked chapters and picks first unlocked chapter", () => {
  const html = `<body><div class="last-chapter"><div class="post-body">
    <div class="box"><div class="uta">
      <div class="imgu">
        <a href="https://olympustaff.com/series/hero-returns">
          <img src="https://cdn.olympustaff.com/images/manga/thumbnail_hero.jpg">
        </a>
      </div>
      <div class="info">
        <a href="https://olympustaff.com/series/hero-returns"><h3>Hero Returns</h3></a>
        <ul>
          <li><i class="fas fa-lock"></i><a href="https://olympustaff.com/series/hero-returns/12">الفصل رقم 12</a></li>
          <li><i class="fas fa-eye-slash"></i><a class="new" href="https://olympustaff.com/series/hero-returns/11">الفصل رقم 11</a></li>
        </ul>
      </div>
    </div></div>
  </div></div></body>`;

  const latest = parseTeamXLatestBoxes(html);
  assert.equal(latest.length, 1);
  assert.equal(latest[0].id, "tx--hero-returns");
  assert.equal(latest[0].latestChapter, 11);
  assert.equal(latest[0].latestChapterSlug, "11");
  assert.equal(latest[0].poster, "https://cdn.olympustaff.com/images/manga/hero.jpg");
});

test("parseTeamXDetailPage parses metadata, unlocked chapters, and pagination", () => {
  const html = `<body>
    <div class="author-info-title"><h1>Dungeons &amp; Artifacts</h1></div>
    <div class="text-right"><img src="https://cdn.olympustaff.com/images/manga/cover.png"></div>
    <div class="review-author-info">
      <a href="https://olympustaff.com/series?genre=action">أكشن</a>
      <a href="https://olympustaff.com/series?genre=fantasy">فانتازيا</a>
    </div>
    <div class="review-content"><p>قصة عربية رائعة عن الزنزانات.</p></div>
    <div class="full-list-info"><small>النوع:</small><small><a>مانهوا كورية</a></small></div>
    <div class="full-list-info"><small>الحالة:</small><small><a>مستمرة</a></small></div>
    <div class="full-list-info"><small>الرسام:</small><small><a>Team Artist</a></small></div>
    <div class="chapter-card" data-date="1700000000" data-number="43">
      <a href="https://olympustaff.com/series/surwjg/43" class="chapter-link">
        <div class="chapter-title">بداية المعركة</div>
      </a>
    </div>
    <div class="chapter-card" data-date="1700003600" data-number="44">
      <span class="locked"><i class="fas fa-lock"></i></span>
      <a href="https://olympustaff.com/series/surwjg/44" class="chapter-link"></a>
    </div>
    <ul class="pagination">
      <li><a class="page-link" href="https://olympustaff.com/series/surwjg?page=2">2</a></li>
      <li><a class="page-link" href="https://olympustaff.com/series/surwjg?page=5">5</a></li>
    </ul>
  </body>`;

  const detail = parseTeamXDetailPage(html, "surwjg");
  assert.equal(detail.rawTitle, "Dungeons & Artifacts");
  assert.equal(detail.source, "manhwa");
  assert.equal(detail.author, "Team Artist");
  assert.deepEqual(detail.genres, ["أكشن", "فانتازيا"]);
  assert.equal(detail.chapters.length, 1);
  assert.equal(detail.chapters[0].number, 43);
  assert.equal(detail.chapters[0].slug, "43");
  assert.equal(detail.lastPage, 5);
});

test("parseTeamXChapterImages extracts img and canvas data-src and blocks unsafe URLs", () => {
  const html = `<body>
    <div class="image_list">
      <img src="https://cdn.olympustaff.com/uploads/m/1/01.webp" class="manga-chapter-img">
      <canvas data-src="https://cdn.olympustaff.com/uploads/m/1/02.webp"></canvas>
      <img src="javascript:alert(1)">
      <img src="http://127.0.0.1/internal.png">
      <img src="https://cdn.olympustaff.com/assets/logo.png">
    </div>
  </body>`;
  const imgs = parseTeamXChapterImages(html);
  assert.deepEqual(imgs, [
    "https://cdn.olympustaff.com/uploads/m/1/01.webp",
    "https://cdn.olympustaff.com/uploads/m/1/02.webp",
  ]);
});

test("MangaTuk normalization filters adult series, coin-locked chapters, and picks unlocked latest", () => {
  const locked = { id: "ch-10", number: 10, coinValue: 5, coinAccess: { locked: true, kind: "paid" } };
  const freeCh = { id: "ch-9", number: 9, coinValue: 0, coinAccess: { locked: false, kind: "free" }, publishedAt: "2026-11-28T10:00:00Z" };
  assert.equal(isMangaTukChapterUnlocked(locked), false);
  assert.equal(isMangaTukChapterUnlocked(freeCh), true);

  const picked = pickLatestUnlockedMangaTukChapter({ latestChapter: locked, recentChapters: [locked, freeCh] });
  assert.equal(picked?.id, "ch-9");

  const blocked = normalizeMangaTukCatalogItem({ id: "bad1", title: "Bad", hasAdultChapters: true, type: "manhwa" });
  assert.equal(blocked, null);

  const item = normalizeMangaTukCatalogItem({
    id: "ser-123",
    slug: "nano-machine",
    title: "Nano Machine",
    associatedNames: "Nano Machine\nنانو ماشين",
    description: "<p>وصف عربي</p>",
    type: "manhwa",
    status: "ongoing",
    coverImage: "https://content.mangatuk.com/cover.webp",
    ratingAvg: 9.2,
    chapterCount: 250,
    hasAdultChapters: false,
    genreNames: ["أكشن", "فنون قتالية"],
    latestChapter: locked,
    recentChapters: [freeCh],
  });
  assert.ok(item);
  assert.equal(item.id, "mt--ser-123");
  assert.equal(item.arabicTitle, "نانو ماشين");
  assert.equal(item.englishTitle, "Nano Machine");
  assert.equal(item.latestChapter, 9);
  assert.equal(item.latestChapterSlug, "ch-9");
  assert.equal(item.source, "manhwa");

  const chList = normalizeMangaTukChapters([locked, freeCh], "nano-machine");
  assert.equal(chList.length, 1);
  assert.equal(chList[0].slug, "ch-9");
});

test("mergeAndDedupeMangaCatalog and mergeAndDedupeMangaLatest interleave and dedupe across sources", () => {
  const az = [
    { id: "az--solo", englishTitle: "Solo Leveling", arabicTitle: "سولو ليفلينج", updatedAt: "2026-11-28T12:00:00Z" },
    { id: "az--tbate", englishTitle: "The Beginning After The End", arabicTitle: "البداية بعد النهاية", updatedAt: "2026-11-28T11:00:00Z" },
  ];
  const tx = [
    { id: "tx--SL", englishTitle: "Solo Leveling", arabicTitle: "", updatedAt: null },
    { id: "tx--estate", englishTitle: "Greatest Estate Developer", arabicTitle: "", updatedAt: null },
  ];
  const mt = [
    { id: "mt--nano", englishTitle: "Nano Machine", arabicTitle: "نانو ماشين", updatedAt: "2026-11-28T12:30:00Z" },
  ];

  const cat = mergeAndDedupeMangaCatalog([az, tx, mt], 10);
  assert.deepEqual(cat.map((x) => x.id), ["az--solo", "mt--nano", "az--tbate", "tx--estate"]);

  const latest = mergeAndDedupeMangaLatest([az, tx, mt], 10);
  assert.deepEqual(latest.map((x) => x.id), ["az--solo", "mt--nano", "az--tbate", "tx--estate"]);
});

test("mergeAndDedupeMangaCatalog preserves multiple items with AniList-style object titles", () => {
  const az = [
    { id: "az--first", title: { romaji: "First Work", english: "First Work", native: "العمل الأول" }, englishTitle: "First Work", arabicTitle: "العمل الأول" },
    { id: "az--second", title: { romaji: "Second Work", english: "Second Work", native: "العمل الثاني" }, englishTitle: "Second Work", arabicTitle: "العمل الثاني" },
    { id: "az--third", title: { romaji: "Third Work", english: "Third Work", native: "العمل الثالث" }, englishTitle: "Third Work", arabicTitle: "العمل الثالث" },
  ];
  const tx = [
    { id: "tx--first-dup", title: "First Work", englishTitle: "First Work", arabicTitle: "" },
    { id: "tx--fourth", title: "Fourth Work", englishTitle: "Fourth Work", arabicTitle: "" },
  ];
  const merged = mergeAndDedupeMangaCatalog([az, tx], 20);
  assert.deepEqual(merged.map((x) => x.id), ["az--first", "az--second", "tx--fourth", "az--third"]);
});
