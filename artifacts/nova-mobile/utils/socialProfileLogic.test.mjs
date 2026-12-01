import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadTsModule(filename) {
  const code = execFileSync(
    "esbuild",
    [path.join(__dirname, filename), "--bundle", "--format=esm", "--platform=node"],
    { encoding: "utf8" }
  );
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

test("NOVA Wrapped computes monthly vs all-time stats, genres, and streak", async () => {
  const { computeNovaWrapped, computeLongestStreakDays } = await loadTsModule("wrappedLogic.ts");
  const now = new Date(2026, 10, 20, 12, 0, 0).getTime(); // Nov 20, 2026
  const day = 86_400_000;
  const watchHistory = [
    { animeId: 21, ep: 12, titleAr: "ون بيس", thumbnail: "https://img/1.jpg", updatedAt: now },
    { animeId: 16498, ep: 25, titleAr: "هجوم العمالقة", thumbnail: "https://img/2.jpg", updatedAt: now - day },
    { animeId: 1535, ep: 37, titleAr: "مذكرة الموت", thumbnail: "https://img/3.jpg", updatedAt: now - 2 * day },
    { animeId: 999, ep: 10, titleAr: "عمل قديم", thumbnail: "https://img/4.jpg", updatedAt: now - 45 * day },
  ];
  const favorites = [
    { id: 21, genres: ["Action", "Adventure"], watchStatus: "watching", addedAt: now },
    { id: 16498, genres: ["Action", "Drama"], watchStatus: "completed", addedAt: now - day },
    { id: 500, mangaId: "solo", contentKind: "manga", genres: ["Action"], addedAt: now - 50 * day },
  ];

  const month = computeNovaWrapped({ watchHistory, favorites, period: "month", nowMs: now });
  assert.equal(month.uniqueAnimeCount, 3);
  assert.equal(month.episodesWatched, 12 + 25 + 37);
  assert.equal(month.longestStreakDays, 3);
  assert.equal(month.topGenres[0].key, "Action");
  assert.equal(month.completedCount, 1);

  const all = computeNovaWrapped({ watchHistory, favorites, mangaWorksReadIds: ["solo", "tbate"], period: "all", nowMs: now });
  assert.equal(all.uniqueAnimeCount, 4);
  assert.equal(all.mangaWorksCount, 2);
  assert.equal(computeLongestStreakDays([now, now - day, now - 2 * day, now - 5 * day]), 3);
});

test("Smart recommendations generate contextual Arabic hooks without network calls", async () => {
  const { buildSmartRecReason } = await loadTsModule("smartRecsLogic.ts");
  const psych = buildSmartRecReason(
    { genres: ["Psychological", "Thriller"], tags: [{ name: "Mind Games", rank: 92 }] },
    { id: 1, genres: ["Psychological", "Mystery"], averageScore: 86 }
  );
  assert.match(psych.hook, /ذكاء/);

  const action = buildSmartRecReason(
    { genres: ["Action", "Adventure"], tags: [{ name: "Swordplay", rank: 88 }] },
    { id: 2, genres: ["Action", "Fantasy"], averageScore: 84 }
  );
  assert.match(action.hook, /المعارك/);
});

test("Verified completion badge [[DONE]] encodes, decodes, and detects completed works", async () => {
  const {
    encodeCommentWithMeta,
    hasVerifiedDoneMarker,
    stripCommentMetaMarkers,
    isWorkCompletedByUser,
  } = await loadTsModule("commentSpoilerLogic.ts");

  const encoded = encodeCommentWithMeta("نهاية أسطورية!", { isSpoiler: true, isVerifiedDone: true });
  assert.equal(hasVerifiedDoneMarker(encoded), true);
  assert.equal(stripCommentMetaMarkers(encoded), "[حرق] نهاية أسطورية!");

  assert.equal(
    isWorkCompletedByUser({
      animeId: 16498,
      totalEps: 25,
      favorites: [],
      watchHistory: [{ animeId: 16498, ep: 25 }],
    }),
    true
  );
  assert.equal(
    isWorkCompletedByUser({
      animeId: 21,
      totalEps: 1100,
      favorites: [{ id: 21, watchStatus: "completed" }],
      watchHistory: [{ animeId: 21, ep: 12 }],
    }),
    true
  );
  assert.equal(
    isWorkCompletedByUser({
      animeId: 21,
      totalEps: 1100,
      favorites: [{ id: 21, watchStatus: "watching" }],
      watchHistory: [{ animeId: 21, ep: 12 }],
    }),
    false
  );
});
