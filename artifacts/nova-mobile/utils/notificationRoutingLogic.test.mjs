import test from "node:test";
import assert from "node:assert/strict";
import { resolveNotificationRouteTarget } from "./notificationRoutingLogic.mjs";

test("anime & donghua notifications route directly to /watch with isDonghua=1 for donghua", () => {
  const anime = resolveNotificationRouteTarget({
    animeId: "171018",
    episode: "12",
    title: "Solo Leveling",
    poster: "https://s4.anilist.co/file/cover.jpg",
  });
  assert.equal(anime.kind, "string");
  assert.match(anime.href, /^\/watch\?anime=171018&anilistId=171018&ep=12/);
  assert.doesNotMatch(anime.href, /isDonghua=1/);

  const donghua = resolveNotificationRouteTarget({
    animeId: "155070",
    episode: "88",
    contentKind: "donghua",
    isDonghua: "1",
    title: "Battle Through the Heavens",
    poster: "https://s4.anilist.co/file/btth.jpg",
  });
  assert.equal(donghua.kind, "string");
  assert.match(donghua.href, /isDonghua=1/);
  assert.match(donghua.href, /ep=88/);
});

test("manga notification routes to /manga/[id] with jumpChapter and jumpChapterSlug", () => {
  const target = resolveNotificationRouteTarget({
    contentKind: "manga",
    mangaId: "rebirth-divine-demon",
    chapter: "63.5",
    chapterSlug: "ch-63-5",
    title: "Rebirth of the Divine Demon",
    poster: "https://anime-nova.top/api/push/poster?url=test",
  });
  assert.equal(target.kind, "object");
  assert.equal(target.pathname, "/manga/[id]");
  assert.equal(target.params.id, "rebirth-divine-demon");
  assert.equal(target.params.jumpChapter, "63.5");
  assert.equal(target.params.jumpChapterSlug, "ch-63-5");
});

test("aw-dubbed with awSeries+episode routes directly to /watch mode=aw-dubbed", () => {
  const target = resolveNotificationRouteTarget({
    contentKind: "aw-dubbed",
    awKey: "detective-conan",
    awSeries: "conan-ar-s1",
    episode: "45",
    title: "المحقق كونان",
    poster: "https://anime-nova.top/api/push/poster?url=conan",
  });
  assert.equal(target.kind, "object");
  assert.equal(target.pathname, "/watch");
  assert.equal(target.params.mode, "aw-dubbed");
  assert.equal(target.params.awSeries, "conan-ar-s1");
  assert.equal(target.params.ep, "45");
});

test("dubbed-anime, sd2, spacetoon/carateen, and animation route directly to episode/watch", () => {
  const az = resolveNotificationRouteTarget({
    contentKind: "dubbed-anime",
    slug: "naruto-dubbed",
    episode: "14",
    title: "ناروتو",
  });
  assert.equal(az.pathname, "/dubbed-anime/episodes/[slug]");
  assert.equal(az.params.autoPlayEp, "14");

  const sp = resolveNotificationRouteTarget({
    contentKind: "dubbed",
    contentKey: "sp:402",
    provider: "sp",
    showId: "402",
    episode: "9",
    epId: "ep-991",
    title: "القناص",
  });
  assert.equal(sp.pathname, "/dubbed/[id]");
  assert.equal(sp.params.provider, "sp");
  assert.equal(sp.params.autoPlayEp, "9");
  assert.equal(sp.params.autoPlayEpId, "ep-991");

  const anim = resolveNotificationRouteTarget({
    contentKind: "animation",
    tmdbId: "1022789",
    mediaType: "movie",
    title: "Inside Out 2",
  });
  assert.equal(anim.kind, "string");
  assert.match(anim.href, /^\/animation\/watch\?id=1022789&type=movie&ep=1/);
});

test("anime news and comment replies/mentions route directly to news tab and comments screen", () => {
  const news = resolveNotificationRouteTarget({
    type: "anime-news",
    contentKind: "news",
    title: "خبر أنمي جديد",
  });
  assert.equal(news.kind, "string");
  assert.equal(news.href, "/(tabs)/news");

  const reply = resolveNotificationRouteTarget({
    type: "comment-reply",
    contentKind: "comment",
    animeId: "16498",
    episode: "5",
    commentId: "cmt-42",
    title: "هجوم العمالقة",
  });
  assert.equal(reply.kind, "object");
  assert.equal(reply.pathname, "/comments");
  assert.equal(reply.params.animeId, "16498");
  assert.equal(reply.params.ep, "5");
  assert.equal(reply.params.highlightId, "cmt-42");
});
