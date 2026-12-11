import test from "node:test";
import assert from "node:assert/strict";
import {
  latestHistoryByWork,
  mergeHistorySnapshots,
  prependHistoryItem,
} from "./watchHistoryLogic.mjs";

test("latestHistoryByWork shows the last watched episode once per work", () => {
  const rows = [
    { animeId: 21, ep: 5, season: 1, updatedAt: 100 },
    { animeId: 21, ep: 8, season: 1, updatedAt: 300 },
    { animeId: 21, ep: 6, season: 1, updatedAt: 200 },
    { animeId: 99, ep: 1, season: 1, updatedAt: 250 },
  ];
  assert.deepEqual(latestHistoryByWork(rows).map((r) => [r.animeId, r.ep]), [[21, 8], [99, 1]]);
});

test("mergeHistorySnapshots does not let stale sync erase an episode started in flight", () => {
  const synced = [{ animeId: 21, ep: 5, season: 1, updatedAt: 100, position: 900 }];
  const current = [
    { animeId: 21, ep: 6, season: 1, updatedAt: 500, position: 4 },
    { animeId: 21, ep: 5, season: 1, updatedAt: 100, position: 900 },
  ];
  const merged = mergeHistorySnapshots(synced, current, new Set(["anime:21:6:1"]));
  assert.equal(merged[0].ep, 6);
  assert.equal(latestHistoryByWork(merged)[0].ep, 6);
});

test("prependHistoryItem replaces the same episode and puts it first", () => {
  const rows = [
    { animeId: 21, ep: 5, season: 1, updatedAt: 100 },
    { animeId: 21, ep: 6, season: 1, updatedAt: 90 },
  ];
  const next = prependHistoryItem(rows, { animeId: 21, ep: 6, season: 1, updatedAt: 500 });
  assert.deepEqual(next.map((r) => r.ep), [6, 5]);
});
