import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LEGACY_CHANNEL_ID,
  UPGRADED_ALERT_CHANNEL_ID,
  resolveDeviceChannelId,
  parseCartoonAlertKey,
  detectNewEpisodesByWatermark,
  buildFcmAndroidConfig,
  normalizePushCategory,
  sanitizeMutedCategories,
  isTokenMutedForCategory,
  resolvePublicNotificationPosterUrl,
  LIGHT_VIBRATION_TIMINGS,
  DEFAULT_NOTIFICATION_POSTER_URL,
  buildAnimeOrDonghuaPushPayload,
  buildMangaPushPayload,
  buildDubbedPushPayload,
  buildNewsPushPayload,
} from "./pushAlertsLogic.mjs";

test("resolveDeviceChannelId preserves upgraded channel and falls back safely for legacy devices", () => {
  assert.equal(UPGRADED_ALERT_CHANNEL_ID, "nova-alerts-v3");
  assert.equal(resolveDeviceChannelId("nova-alerts-v3"), UPGRADED_ALERT_CHANNEL_ID);
  assert.equal(resolveDeviceChannelId("nova-alerts-v2"), "nova-alerts-v2");
  assert.equal(resolveDeviceChannelId(null), DEFAULT_LEGACY_CHANNEL_ID);
  assert.equal(resolveDeviceChannelId("invalid channel!"), DEFAULT_LEGACY_CHANNEL_ID);
});

test("parseCartoonAlertKey parses sp, carateen, and sd2 keys cleanly", () => {
  assert.deepEqual(parseCartoonAlertKey("sp:1251"), { provider: "sp", showId: "1251" });
  assert.deepEqual(parseCartoonAlertKey("carateen:99"), { provider: "carateen", showId: "99" });
  assert.deepEqual(parseCartoonAlertKey("sd2:happy-hammer"), { provider: "sd2", slug: "happy-hammer" });
  assert.equal(parseCartoonAlertKey("16498"), null);
});

test("detectNewEpisodesByWatermark seeds silently first, then detects brand-new epIds including specials", () => {
  const initial = [
    { epId: "101", number: 1, title: "Ep 1" },
    { epId: "102", number: 2, title: "Ep 2" },
  ];
  const seed = detectNewEpisodesByWatermark(null, initial);
  assert.equal(seed.isSeed, true);
  assert.equal(seed.newEpisodes.length, 0);

  const updated = detectNewEpisodesByWatermark(seed.nextState, [
    ...initial,
    { epId: "999", number: 1, title: "Special" },
    { epId: "103", number: 3, title: "Ep 3" },
  ]);
  assert.equal(updated.newEpisodes.length, 2);
  assert.deepEqual(updated.newEpisodes.map((e) => e.epId), ["999", "103"]);
});

test("buildFcmAndroidConfig attaches image, channelId, tag, and default_sound cleanly", () => {
  const cfg = buildFcmAndroidConfig({
    channelId: "nova-alerts-v2",
    sound: "default",
    tag: "episode:213356:24",
    richContent: { image: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx213356.jpg" },
  });
  assert.equal(cfg.priority, "HIGH");
  assert.equal(cfg.notification.channel_id, "nova-alerts-v2");
  assert.equal(cfg.notification.default_sound, true);
  assert.equal(cfg.notification.default_vibrate_timings, false);
  assert.deepEqual(cfg.notification.vibrate_timings, [...LIGHT_VIBRATION_TIMINGS]);
  assert.equal(cfg.notification.image, "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx213356.jpg");
});

test("mute category normalization covers anime, donghua, all dubbed/cartoon aliases, and manga/manhwa/manhua", () => {
  assert.equal(normalizePushCategory("anime_episode"), "anime");
  assert.equal(normalizePushCategory("donghua"), "donghua");
  assert.equal(normalizePushCategory("dubbed-anime"), "dubbed");
  assert.equal(normalizePushCategory("spacetoon"), "dubbed");
  assert.equal(normalizePushCategory("carateen"), "dubbed");
  assert.equal(normalizePushCategory("sd2"), "dubbed");
  assert.equal(normalizePushCategory("cartoon"), "dubbed");
  assert.equal(normalizePushCategory("manga_chapter"), "manga");
  assert.equal(normalizePushCategory("manhwa"), "manga");
  assert.equal(normalizePushCategory("manhua"), "manga");
  assert.deepEqual(sanitizeMutedCategories(["MANGA", "donghua", "dubbed-anime", "manga", "bad"]), ["manga", "donghua", "dubbed"]);
  assert.equal(isTokenMutedForCategory(["donghua"], "donghua"), true);
  assert.equal(isTokenMutedForCategory(["donghua"], "anime"), false);
});

test("resolvePublicNotificationPosterUrl keeps open JPEG/PNG CDNs and proxies WebP/dubbed/protected posters through /api/push/poster", () => {
  assert.equal(
    resolvePublicNotificationPosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg"),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg",
  );
  assert.match(
    resolvePublicNotificationPosterUrl("https://anime-nova.top/api/dubbed/sd2/poster?url=https%3A%2F%2Fwatch.stardima.com%2Fp.webp"),
    /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/,
  );
  assert.match(
    resolvePublicNotificationPosterUrl("https://azorafly.com/wp-content/uploads/cover.webp"),
    /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/,
  );
});

test("buildAnimeOrDonghuaPushPayload distinguishes Chinese Donghua with poster and direct episode routing data", () => {
  const donghua = buildAnimeOrDonghuaPushPayload({
    animeId: 213356,
    title: "Beyond Time's Gaze 2",
    romaji: "Guangyin Zhi Wai 2",
    english: "Beyond Time's Gaze 2",
    episode: 24,
    posterUrl: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx213356.jpg",
    isDonghua: true,
  });
  assert.equal(donghua.category, "donghua");
  assert.equal(donghua.title, "🐉 حلقة دونغهوا جديدة!");
  assert.equal(donghua.data.contentKind, "donghua");
  assert.equal(donghua.data.isDonghua, true);
  assert.equal(donghua.data.animeId, 213356);
  assert.equal(donghua.data.episode, 24);
  assert.equal(donghua.posterUrl, "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx213356.jpg");
});

test("buildMangaPushPayload includes chapterSlug, chapter, and proxied poster for direct reader launch", () => {
  const manhwa = buildMangaPushPayload({
    mangaId: "az--solo-leveling",
    titleAr: "سولو ليفلينغ",
    typeLabel: "مانهوا",
    source: "manhwa",
    chapter: 185,
    chapterSlug: "chapter-185",
    posterUrl: "https://storage.azorafly.com/cover.webp",
  });
  assert.equal(manhwa.category, "manga");
  assert.equal(manhwa.data.mangaId, "az--solo-leveling");
  assert.equal(manhwa.data.chapter, 185);
  assert.equal(manhwa.data.chapterSlug, "chapter-185");
  assert.match(manhwa.posterUrl, /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/);
});

test("buildDubbedPushPayload preserves awSeries, slug, sd2Slug, sp/carateen showId, epId, and poster for direct episode playback", () => {
  const aw = buildDubbedPushPayload({
    contentKind: "aw-dubbed",
    awKey: "Zootopia 1",
    awSeries: "Zootopia+ Dub",
    titleAr: "زوتوبيا",
    episode: 2,
    posterUrl: "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/abc.jpg",
  });
  assert.equal(aw.category, "dubbed");
  assert.equal(aw.data.awSeries, "Zootopia+ Dub");
  assert.equal(aw.data.episode, 2);
  assert.equal(aw.posterUrl, "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/abc.jpg");

  const sp = buildDubbedPushPayload({
    contentKind: "dubbed",
    provider: "sp",
    showId: "1251",
    epId: "9088",
    titleAr: "المحقق كونان",
    episode: 14,
    posterUrl: "https://anime-nova.top/api/dubbed/carateen/poster?url=https%3A%2F%2Fcdn.spacetoongo.com%2Fx.webp",
  });
  assert.equal(sp.data.provider, "sp");
  assert.equal(sp.data.showId, "1251");
  assert.equal(sp.data.epId, "9088");
  assert.equal(sp.data.episode, 14);
  assert.match(sp.posterUrl, /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/);
});

test("news category, tg-media/news poster proxy, and buildNewsPushPayload work cleanly", () => {
  assert.equal(normalizePushCategory("news"), "news");
  assert.equal(normalizePushCategory("anime_news"), "news");
  assert.equal(normalizePushCategory("anime-news"), "news");
  assert.match(
    resolvePublicNotificationPosterUrl("/api/news/image?url=https%3A%2F%2Fexample.com%2Fa.jpg"),
    /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/,
  );
  assert.match(
    resolvePublicNotificationPosterUrl("/api/tg-media/poster/17"),
    /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/,
  );
  const news = buildNewsPushPayload({
    id: "n1",
    title: "إعلان الموسم الجديد",
    description: "تفاصيل العرض الأول",
    posterUrl: "/api/news/image?url=https%3A%2F%2Fexample.com%2Fb.jpg",
  });
  assert.equal(news.category, "news");
  assert.equal(news.data.type, "anime-news");
  assert.equal(news.data.contentKind, "news");
  assert.match(news.posterUrl || "", /^https:\/\/anime-nova\.top\/api\/push\/poster\?url=/);
  const fallbackNews = buildNewsPushPayload({ id: "n2", title: "خبر بدون صورة" });
  assert.equal(fallbackNews.posterUrl, DEFAULT_NOTIFICATION_POSTER_URL);
});

test("film push categories are scope-separated from anime categories", () => {
  assert.equal(normalizePushCategory("animation"), "dubbed");
  assert.equal(normalizePushCategory("animation", "film"), "animation");
  assert.equal(normalizePushCategory("movie", "film"), "film");
  assert.equal(normalizePushCategory("stardima", "film"), "drama");
  assert.equal(normalizePushCategory("manga", "film"), null);
  assert.deepEqual(sanitizeMutedCategories(["film", "animation", "manga", "film"], "film"), ["film", "animation"]);
  assert.equal(isTokenMutedForCategory(["animation"], "animation_new", "film"), true);
  assert.equal(isTokenMutedForCategory(["film"], "animation_new", "film"), false);
});
