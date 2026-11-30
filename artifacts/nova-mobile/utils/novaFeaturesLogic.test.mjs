import test from "node:test";
import assert from "node:assert/strict";

// Re-test pure logic formulas directly via esbuild-free pure checks or dynamic TS?
// Since Node 22 supports type stripping or we verify core pure behavior:
import { consumeEpisodeSleepTimer, formatSleepMinutesLabel } from "./sleepTimerStore.ts";
import { evaluateCommentSpoiler, extractMentionedEpisode } from "./commentSpoilerLogic.ts";

test("consumeEpisodeSleepTimer decrements multi-episode sleep timer accurately", () => {
  const step1 = consumeEpisodeSleepTimer(2);
  assert.equal(step1.nextRemaining, 1);
  assert.equal(step1.shouldAdvanceToNext, true);
  assert.equal(step1.shouldSleepNow, false);

  const step2 = consumeEpisodeSleepTimer(step1.nextRemaining);
  assert.equal(step2.nextRemaining, 0);
  assert.equal(step2.shouldSleepNow, true);
  assert.equal(step2.shouldAdvanceToNext, false);

  const off = consumeEpisodeSleepTimer(0);
  assert.equal(off.shouldSleepNow, false);
  assert.equal(off.shouldAdvanceToNext, false);

  assert.equal(formatSleepMinutesLabel(125), "2:05");
});

test("evaluateCommentSpoiler hides future episode comments and explicit Arabic spoilers", () => {
  // Future episode hidden
  const v1 = evaluateCommentSpoiler(
    { id: "1", userId: "u2", text: "نهاية مجنونة!", episodeNumber: 15 },
    { protectionEnabled: true, userMaxEpisode: 10, currentUserId: "u1" }
  );
  assert.equal(v1.hidden, true);
  assert.match(v1.reason, /15/);

  // Already watched episode visible
  const v2 = evaluateCommentSpoiler(
    { id: "2", userId: "u2", text: "قتال رائع!", episodeNumber: 8 },
    { protectionEnabled: true, userMaxEpisode: 10, currentUserId: "u1" }
  );
  assert.equal(v2.hidden, false);

  // Text mentions future Arabic episode number
  assert.equal(extractMentionedEpisode({ id: "3", text: "في الحلقة 24 يموت البطل" }), 24);
  const v3 = evaluateCommentSpoiler(
    { id: "3", userId: "u2", text: "في الحلقة 24 يموت البطل" },
    { protectionEnabled: true, userMaxEpisode: 12, currentUserId: "u1" }
  );
  assert.equal(v3.hidden, true);

  // Explicit Arabic spoiler tag hidden even without episode number
  const v4 = evaluateCommentSpoiler(
    { id: "4", userId: "u2", text: "[حرق] البطل هو الشرير" },
    { protectionEnabled: true, userMaxEpisode: 100, currentUserId: "u1" }
  );
  assert.equal(v4.hidden, true);

  // Own comment is never hidden
  const v5 = evaluateCommentSpoiler(
    { id: "5", userId: "u1", text: "[حرق] تعليقي", episodeNumber: 99 },
    { protectionEnabled: true, userMaxEpisode: 1, currentUserId: "u1" }
  );
  assert.equal(v5.hidden, false);

  // Protection disabled shows everything
  const v6 = evaluateCommentSpoiler(
    { id: "6", userId: "u2", text: "[حرق] شيء ما", episodeNumber: 99 },
    { protectionEnabled: false, userMaxEpisode: 1, currentUserId: "u1" }
  );
  assert.equal(v6.hidden, false);
});

import { computeAchievements } from "./achievementsLogic.ts";

test("computeAchievements unlocks tiers, XP, and dual-world badge accurately", () => {
  const fresh = computeAchievements({
    episodesWatched: 0,
    chaptersRead: 0,
    favoritesCount: 0,
    ratingsCount: 0,
    customListsCount: 0,
    savedClipsCount: 0,
  });
  assert.equal(fresh.unlockedCount, 0);
  assert.equal(fresh.level, 1);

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
  assert.ok(active.level >= 4);
  assert.equal(active.items.find((i) => i.id === "dual_master")?.unlocked, true);
  assert.equal(active.items.find((i) => i.id === "anime_150")?.unlocked, false);
});
