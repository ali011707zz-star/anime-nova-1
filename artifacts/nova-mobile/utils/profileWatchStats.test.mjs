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

test("extractLocalMangaReadSummary counts unique chapters and works across v1/v2/favorites", () => {
  const res = mod.extractLocalMangaReadSummary({
    worksReadRaw: ["berserk"],
    legacyChaptersRaw: ["solo::ch-1", "solo::ch-2"],
    v2ChaptersRaw: [
      { m: "solo", c: "ch-2" }, // duplicate ignored
      { m: "one-piece", c: "ch-1100" },
    ],
    favorites: [{ id: 1, mangaId: "vagabond", contentKind: "manga", title: "Vagabond", english: "Vagabond", thumbnail: "", score: 92, episodes: 0, genres: [] }],
  });
  assert.equal(res.mangaChaptersRead, 3);
  assert.equal(res.mangaWorksCount, 4);
});

test("mergeProfileStats picks un-capped server totals over 100-item local watchHistory", () => {
  const local = mod.computeLocalProfileWatchStats({
    watchHistory: Array.from({ length: 100 }, (_, i) => ({
      animeId: 10,
      ep: i + 1,
      title: "A",
      english: "A",
      thumbnail: "",
      updatedAt: i + 1,
    })),
    favorites: [],
    mangaChaptersReadCount: 12,
  });
  const merged = mod.mergeProfileStats(local, {
    episodesWatched: 204,
    moviesWatched: 5,
    mangaCount: 18,
    mangaChaptersRead: 340,
    watchTime: { months: 0, days: 3, hours: 9, totalHours: 81 },
  });
  assert.equal(merged.episodesWatched, 204);
  assert.equal(merged.mangaChaptersRead, 340);
  assert.equal(merged.mangaCount, 18);
  assert.equal(merged.watchTime.totalHours, 81);
});
