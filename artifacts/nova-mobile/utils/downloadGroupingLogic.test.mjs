import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDownloadGroups,
  matchRecoveredTitleToExisting,
} from "./downloadGroupingLogic.mjs";

test("merges English title, Arabic title, and disk-recovered animeId=0 orphan into one card", () => {
  const items = [
    { id: "1", animeId: 97940, ep: 1, title: "Black Clover", cover: "https://img/bc.jpg", fileSize: 100, downloadedAt: 1000 },
    { id: "2", animeId: 97940, ep: 2, title: "Black Clover", cover: "https://img/bc.jpg", fileSize: 100, downloadedAt: 2000 },
    { id: "3", animeId: 97940, ep: 3, title: "بلاك كلوفر", cover: "https://img/bc.jpg", fileSize: 120, downloadedAt: 3000 },
    { id: "4", animeId: 0, ep: 4, title: "Black-Clover", cover: "", fileSize: 80, downloadedAt: 4000 },
    { id: "5", animeId: 115230, ep: 1, title: "برج السماء", cover: "https://img/tog.jpg", fileSize: 200, downloadedAt: 2500 },
  ];

  const groups = buildDownloadGroups(items);
  assert.equal(groups.length, 2);
  const bc = groups.find((g) => g.animeId === 97940);
  assert.ok(bc);
  assert.equal(bc.key, "anime:97940");
  assert.equal(bc.items.length, 4);
  assert.equal(bc.cover, "https://img/bc.jpg");
  assert.equal(bc.totalSize, 400);
  assert.equal(bc.title, "Black Clover");
});

test("matchRecoveredTitleToExisting inherits real animeId and cover", () => {
  const existing = [
    { animeId: 97940, title: "Black Clover", cover: "https://img/bc.jpg" },
  ];
  const matched = matchRecoveredTitleToExisting(existing, "Black-Clover");
  assert.equal(matched?.animeId, 97940);
  assert.equal(matched?.cover, "https://img/bc.jpg");
});
