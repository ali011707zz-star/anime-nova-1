import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const statsTsPath = path.resolve("artifacts/nova-mobile/utils/profileWatchStats.ts");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nova-stats-test-"));
const outJs = path.join(tmpDir, "profileWatchStats.mjs");
execFileSync("esbuild", [statsTsPath, "--bundle", "--format=esm", "--platform=node", "--outfile=" + outJs]);
const mod = await import(pathToFileURL(outJs).href);

test("decomposeWatchMinutes breaks down months, days, and remaining hours", () => {
  const res = mod.decomposeWatchMinutes((6 * 30 * 24 + 3 * 24 + 13) * 60);
  assert.deepEqual(res, {
    months: 6,
    days: 3,
    hours: 13,
    totalHours: 6 * 30 * 24 + 3 * 24 + 13,
  });
});

test("computeLocalProfileWatchStats counts unique episodes, films, manga works, and durations", () => {
  const res = mod.computeLocalProfileWatchStats({
    watchHistory: [
      { animeId: 10, ep: 1, title: "A", english: "A", thumbnail: "", updatedAt: 1, position: 1200, duration: 1440 },
      { animeId: 10, ep: 1, title: "A", english: "A", thumbnail: "", updatedAt: 2, position: 1200, duration: 1440 }, // duplicate episode ignored
      { animeId: 10, ep: 2, title: "A", english: "A", thumbnail: "", updatedAt: 3 }, // defaults to 24 min
      { animeId: 99, ep: 1, catalogMediaType: "movie", title: "Film", english: "Film", thumbnail: "", updatedAt: 4 }, // film defaults to 90 min
    ],
    favorites: [
      { id: 1, mangaId: "m1", contentKind: "manga", title: "M", english: "M", thumbnail: "", score: 90, episodes: 10, genres: [] },
    ],
    mangaWorksReadIds: ["m2"],
  });
  assert.equal(res.episodesWatched, 3);
  assert.equal(res.moviesWatched, 1);
  assert.equal(res.animeCount, 2);
  assert.equal(res.mangaCount, 2);
  assert.equal(res.favoritesCount, 1);
  // 20 min + 24 min + 90 min = 134 min => 2 hours
  assert.equal(res.watchTime.totalHours, 2);
  assert.equal(res.watchTime.hours, 2);
});
