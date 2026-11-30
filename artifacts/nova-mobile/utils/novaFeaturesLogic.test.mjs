import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nodeMajor = Number(process.versions.node.split(".")[0] || "20");
let tmpDir = null;

function loadTsModule(relFile) {
  const entry = path.join(__dirname, relFile);
  if (nodeMajor >= 22) {
    return import(pathToFileURL(entry).href);
  }
  if (!tmpDir) tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nova-feat-test-"));
  const out = path.join(tmpDir, relFile.replace(/\.ts$/, ".mjs"));
  execFileSync("esbuild", [entry, "--bundle", "--format=esm", "--platform=node", `--outfile=${out}`], {
    stdio: "pipe",
  });
  return import(pathToFileURL(out).href);
}

const [
  { consumeEpisodeSleepTimer, formatSleepMinutesLabel },
  { evaluateCommentSpoiler, extractMentionedEpisode },
  { computeAchievements, resolveActiveBadgeTitle },
] = await Promise.all([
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

test("computeAchievements hides locked badges under 5 and auto-evolves up to 1000 anime and 300 manga", () => {
  const starter = computeAchievements({ animeCount: 2, mangaCount: 3 });
  assert.equal(starter.totalUnlocked, 0);
  assert.equal(starter.highestBadgeTitle, null);
  assert.equal(starter.animeTrack.nextMilestone?.target, 5);
  assert.equal(starter.mangaTrack.nextMilestone?.target, 5);

  const fiveAnime = computeAchievements({ animeCount: 5, mangaCount: 0 });
  assert.equal(fiveAnime.totalUnlocked, 1);
  assert.equal(fiveAnime.highestBadgeTitle, "متابع أنمي");
  assert.equal(resolveActiveBadgeTitle(fiveAnime, null), "متابع أنمي");

  const evolved = computeAchievements({ animeCount: 15, mangaCount: 0 });
  assert.equal(evolved.totalUnlocked, 2);
  assert.equal(resolveActiveBadgeTitle(evolved, null), "هاوي أنمي");
  assert.equal(resolveActiveBadgeTitle(evolved, "متابع أنمي"), "متابع أنمي");

  const maxed = computeAchievements({ animeCount: 1000, mangaCount: 300 });
  assert.equal(maxed.animeTrack.currentMilestone?.badgeTitle, "إمبراطور الأنمي");
  assert.equal(maxed.mangaTrack.currentMilestone?.badgeTitle, "ملك المانهوا");
  assert.equal(maxed.animeTrack.nextMilestone, null);
  assert.equal(maxed.mangaTrack.nextMilestone, null);
});
