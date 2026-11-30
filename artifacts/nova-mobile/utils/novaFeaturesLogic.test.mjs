import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nova-feat-test-"));

function loadTsModule(relFile) {
  const entry = path.join(__dirname, relFile);
  const out = path.join(tmpDir, relFile.replace(/\.ts$/, ".mjs"));
  execFileSync("esbuild", [entry, "--bundle", "--format=esm", "--platform=node", `--outfile=${out}`], {
    stdio: "pipe",
  });
  return import(pathToFileURL(out).href);
}

const [{ consumeEpisodeSleepTimer, formatSleepMinutesLabel }, { evaluateCommentSpoiler, extractMentionedEpisode }, { computeAchievements }] =
  await Promise.all([
    loadTsModule("sleepTimerStore.ts"),
    loadTsModule("commentSpoilerLogic.ts"),
    loadTsModule("achievementsLogic.ts"),
  ]);

test("consumeEpisodeSleepTimer decrements multi-episode sleep timer accurately", () => {
  const step1 = consumeEpisodeSleepTimer(2);
  assert.equal(step1.nextRemaining, 1);
  assert.equal(step1.shouldAdvanceToNext, true);
  assert.equal(step1.shouldSleepNow, false);

  const step2 = consumeEpisodeSleepTimer(step1.nextRemaining);
  assert.equal(step2.nextRemaining, 0);
  assert.equal(step2.shouldSleepNow, true);
  assert.equal(step2.shouldAdvanceToNext, false);

  assert.equal(formatSleepMinutesLabel(125), "2:05");
});

test("evaluateCommentSpoiler hides future episode comments and explicit Arabic spoilers", () => {
  const v1 = evaluateCommentSpoiler(
    { id: "1", userId: "u2", text: "نهاية مجنونة!", episodeNumber: 15 },
    { protectionEnabled: true, userMaxEpisode: 10, currentUserId: "u1" }
  );
  assert.equal(v1.hidden, true);

  const v2 = evaluateCommentSpoiler(
    { id: "2", userId: "u2", text: "قتال رائع!", episodeNumber: 8 },
    { protectionEnabled: true, userMaxEpisode: 10, currentUserId: "u1" }
  );
  assert.equal(v2.hidden, false);

  assert.equal(extractMentionedEpisode({ id: "3", text: "في الحلقة 24 يموت البطل" }), 24);
  const v4 = evaluateCommentSpoiler(
    { id: "4", userId: "u2", text: "[حرق] البطل هو الشرير" },
    { protectionEnabled: true, userMaxEpisode: 100, currentUserId: "u1" }
  );
  assert.equal(v4.hidden, true);

  const v5 = evaluateCommentSpoiler(
    { id: "5", userId: "u1", text: "[حرق] تعليقي", episodeNumber: 99 },
    { protectionEnabled: true, userMaxEpisode: 1, currentUserId: "u1" }
  );
  assert.equal(v5.hidden, false);
});

test("computeAchievements unlocks tiers, XP, and dual-world badge accurately", () => {
  const active = computeAchievements({
    episodesWatched: 55,
    chaptersRead: 25,
    favoritesCount: 16,
    ratingsCount: 6,
    customListsCount: 3,
    savedClipsCount: 4,
  });
  assert.equal(active.unlockedCount, 10);
  assert.ok(active.totalXp > 1000);
  assert.equal(active.items.find((i) => i.id === "dual_master")?.unlocked, true);
  assert.equal(active.items.find((i) => i.id === "anime_150")?.unlocked, false);
});
