import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveDubbedWorldTarget,
  filterDubbedContinueWatching,
  buildDubbedHeroSlides,
  resolveDubbedWorldBackAction,
} from "./dubbedWorldLogic.mjs";

test("resolveDubbedWorldTarget maps default and legacy tab params accurately", () => {
  assert.deepEqual(resolveDubbedWorldTarget(undefined), { worldTab: "home", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("home"), { worldTab: "home", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("anime"), { worldTab: "anime", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("spacetoon"), { worldTab: "spacetoon", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("cartoon2"), { worldTab: "cartoon", cartoonSubTab: "cartoon2" });
  assert.deepEqual(resolveDubbedWorldTarget("animation"), { worldTab: "cartoon", cartoonSubTab: "animation" });
  assert.deepEqual(resolveDubbedWorldTarget("riyo_animation"), { worldTab: "cartoon", cartoonSubTab: "riyo_animation" });
  assert.deepEqual(resolveDubbedWorldTarget("cartoon"), { worldTab: "cartoon", cartoonSubTab: "cartoon" });
  assert.deepEqual(resolveDubbedWorldTarget("cartoon3"), { worldTab: "cartoon", cartoonSubTab: "cartoon3" });
});

test("filterDubbedContinueWatching excludes subbed anime, deduplicates series, and sorts newest first", () => {
  const history = [
    { animeId: 1, contentKind: "anime", contentKey: "1", title: "One Piece", ep: 100, updatedAt: 5000 },
    { animeId: 2, contentKind: "dubbed", contentKey: "sp:10", title: "كونان", ep: 3, position: 600, duration: 1200, updatedAt: 2000 },
    { animeId: 2, contentKind: "dubbed", contentKey: "sp:10", title: "كونان", ep: 4, position: 300, duration: 1200, updatedAt: 4000 },
    { animeId: 3, contentKind: "aw-dubbed", contentKey: "naruto", title: "ناروتو مدبلج", ep: 12, position: 1000, duration: 1200, updatedAt: 3000 },
    { animeId: 4, contentKind: "stardima", contentKey: "ben10", title: "بن 10", ep: 1, position: 0, duration: 0, updatedAt: 6000 },
  ];
  const res = filterDubbedContinueWatching(history);
  assert.equal(res.length, 3);
  assert.equal(res[0].item.contentKey, "ben10");
  assert.equal(res[0].progressPercent, 0);
  assert.equal(res[1].item.contentKey, "sp:10");
  assert.equal(res[1].item.ep, 4);
  assert.equal(res[1].progressPercent, 25);
  assert.equal(res[2].item.contentKey, "naruto");
  assert.equal(res[2].progressPercent, 83);
});

test("buildDubbedHeroSlides interleaves providers, skips missing posters, and deduplicates Arabic titles", () => {
  const mk = (uid, title, poster) => ({
    uid,
    title,
    badge: "مدبلج",
    badgeColor: "#06B6D4",
    poster,
    pathname: "/dubbed/[id]",
    params: { id: uid },
  });
  const slides = buildDubbedHeroSlides({
    animezid: [mk("a1", "المحقق كونان", "https://img/a1.jpg"), mk("a2", "دراغون بول", "")],
    spacetoon: [mk("s1", "المحقق كونان", "https://img/s1.jpg"), mk("s2", "القناص", "https://img/s2.jpg")],
    cartoon2: [mk("c1", "بن 10", "https://img/c1.jpg")],
    animation: [mk("w1", "سبونج بوب", "https://img/w1.jpg")],
  }, 5);
  assert.deepEqual(
    slides.map((x) => x.uid),
    ["a1", "s2", "c1", "w1"],
  );
});

test("resolveDubbedWorldBackAction prioritizes drawer -> search -> dubbed home -> exit world", () => {
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: true, searchOpen: true, worldTab: "anime" }), "close-drawer");
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: false, searchOpen: true, worldTab: "anime" }), "close-search");
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: false, searchOpen: false, worldTab: "spacetoon" }), "go-dubbed-home");
  assert.equal(resolveDubbedWorldBackAction({ drawerOpen: false, searchOpen: false, worldTab: "home" }), "exit-world");
});
