import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveDubbedWorldTarget,
  filterDubbedContinueWatching,
  buildDubbedHeroSlides,
  resolveDubbedWorldBackAction,
  upgradeDubbedPosterUrl,
} from "./dubbedWorldLogic.mjs";

test("resolveDubbedWorldTarget maps default and legacy tab params accurately", () => {
  assert.deepEqual(resolveDubbedWorldTarget(undefined), { worldTab: "home", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("anime"), { worldTab: "anime", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("spacetoon"), { worldTab: "spacetoon", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("animation"), { worldTab: "cartoon", cartoonSubTab: "animation" });
  assert.deepEqual(resolveDubbedWorldTarget("riyo_animation"), { worldTab: "cartoon", cartoonSubTab: "riyo_animation" });
  assert.deepEqual(resolveDubbedWorldTarget("cartoon"), { worldTab: "cartoon", cartoonSubTab: "cartoon" });
  assert.deepEqual(resolveDubbedWorldTarget("cartoon2"), { worldTab: "cartoon", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("cartoon3"), { worldTab: "cartoon", cartoonSubTab: "cartoon3" });
});

test("upgradeDubbedPosterUrl serves w780 on hero, w500 on mobile cards, and w342 on TV cards", () => {
  const base = "https://anime-nova.top";
  const src = "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/abc123.jpg";
  assert.equal(
    upgradeDubbedPosterUrl(src, { surface: "hero", tvMode: false, baseUrl: base }),
    "https://anime-nova.top/api/source-catalog/tmdb-poster/w780/abc123.jpg",
  );
  assert.equal(
    upgradeDubbedPosterUrl(src, { surface: "card", tvMode: false, baseUrl: base }),
    "https://anime-nova.top/api/source-catalog/tmdb-poster/w500/abc123.jpg",
  );
  assert.equal(
    upgradeDubbedPosterUrl(src, { surface: "card", tvMode: true, baseUrl: base }),
    "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/abc123.jpg",
  );
  assert.equal(
    upgradeDubbedPosterUrl("https://laroza-tv.monster/uploads/thumbs/a.jpg", { surface: "card", tvMode: false, baseUrl: base }),
    "https://anime-nova.top/api/dubbed/laroza/poster?url=https%3A%2F%2Flaroza-tv.monster%2Fuploads%2Fthumbs%2Fa.jpg&v=2",
  );
});

test("filterDubbedContinueWatching excludes subbed anime, deduplicates series, and sorts newest first", () => {
  const history = [
    { animeId: 1, contentKind: "anime", title: "One Piece", ep: 1000, position: 500, duration: 1400, updatedAt: 5000 },
    { animeId: 2, contentKind: "dubbed", contentKey: "conan", title: "المحقق كونان", ep: 5, position: 300, duration: 1200, updatedAt: 1000 },
    { animeId: 2, contentKind: "dubbed", contentKey: "conan", title: "المحقق كونان", ep: 6, position: 600, duration: 1200, updatedAt: 4000 },
    { animeId: 3, contentKind: "aw-dubbed", contentKey: "naruto", title: "ناروتو مدبلج", ep: 12, position: 1000, duration: 1200, updatedAt: 3000 },
    { animeId: 4, contentKind: "stardima", contentKey: "ben10", title: "بن 10", ep: 2, position: 0, duration: 0, updatedAt: 2000 },
  ];
  const res = filterDubbedContinueWatching(history);
  assert.equal(res.length, 3);
  assert.equal(res[0].item.contentKey, "conan");
  assert.equal(res[0].item.ep, 6);
  assert.equal(res[0].progressPercent, 50);
  assert.equal(res[1].item.contentKey, "naruto");
  assert.equal(res[1].progressPercent, 83);
  assert.equal(res[2].item.contentKey, "ben10");
  assert.equal(res[2].progressPercent, 0);
});

test("buildDubbedHeroSlides ranks HD TMDB posters first, skips missing posters, and deduplicates titles", () => {
  const slide = (uid, title, poster) => ({
    uid,
    title,
    badge: "مدبلج",
    badgeColor: "#06B6D4",
    poster,
    pathname: "/dubbed/[id]",
    params: { id: uid },
  });
  const slides = buildDubbedHeroSlides({
    cartoon2: [
      slide("c-low", "عمل قديم", "https://anime-nova.top/api/tg-media/poster/46"),
      slide("c-hd", "عمل حديث HD", "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/hd1.jpg"),
    ],
    animezid: [
      slide("a1", "أكاديمية بطلي", "https://anime-nova.top/api/dubbed/animezid/poster?url=x"),
      slide("a2", "بدون صورة", ""),
    ],
    spacetoon: [
      slide("s1", "اكاديمية بطلي", "https://anime-nova.top/api/tg-media/poster/21"),
      slide("s2", "القناص", "https://anime-nova.top/api/dubbed/carateen/poster?url=y"),
    ],
    animation: [
      slide("w1", "الأميرة والضفدع", "https://anime-nova.top/api/source-catalog/tmdb-poster/w342/hd2.jpg"),
    ],
  }, 5);
  assert.equal(slides[0].uid, "c-hd");
  assert.equal(slides.some((s) => s.uid === "a2"), false);
  assert.equal(slides.filter((s) => s.uid === "a1" || s.uid === "s1").length, 1);
  assert.ok(slides.length >= 4);
});

test("resolveDubbedWorldBackAction prioritizes drawer -> search -> dubbed home -> exit world", () => {
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: true, searchOpen: true, worldTab: "anime" }), "close-drawer");
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: false, searchOpen: true, worldTab: "anime" }), "close-search");
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: false, searchOpen: false, worldTab: "spacetoon" }), "go-dubbed-home");
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: false, searchOpen: false, worldTab: "home" }), "exit-world");
});
