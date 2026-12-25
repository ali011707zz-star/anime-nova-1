import test from "node:test";
import assert from "node:assert/strict";
import {
  shouldCacheUnifiedSearch,
  mergeMangaCatalogSearch,
  resolveJumpChapter,
  selectOstVideo,
  ostBadgeLabel,
  isClearableSettingsKey,
  formatStorageKb,
} from "./auditClientLogic.mjs";

test("empty or degraded unified search is never cached", () => {
  assert.equal(shouldCacheUnifiedSearch({ ok: true, degraded: false, items: [{ key: "a" }] }), true);
  assert.equal(shouldCacheUnifiedSearch({ ok: true, degraded: false, items: [] }), false);
  assert.equal(shouldCacheUnifiedSearch({ ok: true, degraded: true, items: [{ key: "a" }] }), false);
  assert.equal(shouldCacheUnifiedSearch({ ok: false, degraded: false, items: [{ key: "a" }] }), false);
});

test("Solo Leveling from manhwa source appears in manga-tab search, once", () => {
  const manga = [{ id: "m1", source: "manga", title: { english: "One Piece" } }];
  const manhwa = [
    { id: "az--solo", source: "manhwa", title: { english: "Solo Leveling" } },
    { id: "m2", source: "manga", title: { english: "One Piece" } },
  ];
  const merged = mergeMangaCatalogSearch(manga, manhwa);
  assert.deepEqual(merged.map((i) => i.id), ["m1", "az--solo"]);
});

test("chapter 16 with a list ending at 15 is unavailable, not chapter 15", () => {
  const chapters = Array.from({ length: 15 }, (_, i) => ({
    slug: `ch-${i + 1}`,
    number: i + 1,
  }));
  const beyond = resolveJumpChapter(chapters, "16");
  assert.equal(beyond.target, null);
  assert.equal(beyond.unavailable, true);
  assert.equal(beyond.latest, 15);
  assert.equal(resolveJumpChapter(chapters, "15").target.slug, "ch-15");
  assert.equal(resolveJumpChapter(chapters, "", "missing").unavailable, true);
});

test("OST video is capped at 720p and OP badge keeps its number", () => {
  const hdOnly = { type: "OP", sequence: 0, videoUrl: "https://x/op-1080.webm", resolution: 1080 };
  assert.equal(selectOstVideo(hdOnly), null);
  assert.equal(selectOstVideo(hdOnly, { tvMode: true }), null);
  assert.equal(ostBadgeLabel(hdOnly), "OP1");
  const mixed = {
    type: "OP",
    sequence: 2,
    videoUrl: "https://x/op-480.webm",
    resolution: 480,
    videoUrlHd: "https://x/op-720.webm",
    resolutionHd: 720,
  };
  assert.equal(selectOstVideo(mixed).resolution, 480);
  assert.equal(selectOstVideo(mixed, { tvMode: true }).resolution, 720);
  assert.equal(ostBadgeLabel(mixed), "OP2");
  assert.equal(selectOstVideo({ videoUrl: "https://x/op.webm", resolution: null }), null);
});

test("settings clear removes cache/settings only, preserving user data", () => {
  for (const key of ["nova-home-cache", "nova:anime-detail:v1:1", "searchHistory", "nova-theme", "pref-autoplay"]) {
    assert.equal(isClearableSettingsKey(key), true, key);
  }
  for (const key of ["nova-mobile-user", "nova-favorites", "nova-history", "nova-downloads", "manga-downloads", "user-ratings"]) {
    assert.equal(isClearableSettingsKey(key), false, key);
  }
  assert.equal(formatStorageKb(0), "0KB");
  assert.equal(formatStorageKb(512), "512KB");
  assert.equal(formatStorageKb(1536), "1.5MB");
});
