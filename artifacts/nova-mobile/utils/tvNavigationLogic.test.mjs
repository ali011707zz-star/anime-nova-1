import test from "node:test";
import assert from "node:assert/strict";
import {
  computeTvRailScrollPlan,
  dedupeLatestEpisodeItems,
} from "./tvNavigationLogic.mjs";

test("computeTvRailScrollPlan proactively scrolls when stepping onto the leading edge (far-left in RTL)", () => {
  const viewable = new Set([0, 1, 2, 3, 4]);
  // Moving from index 3 -> 4 (the leftmost visible card) must pre-scroll to reveal card 5
  const plan = computeTvRailScrollPlan({
    index: 4,
    prevIndex: 3,
    viewableIndices: viewable,
    minViewable: 0,
    maxViewable: 4,
  });
  assert.equal(plan.shouldScroll, true);
  assert.ok(plan.viewPosition >= 0.5 && plan.viewPosition <= 0.75);
});

test("computeTvRailScrollPlan does NOT drift horizontally when entering mid-row vertically", () => {
  const viewable = new Set([0, 1, 2, 3, 4]);
  const plan = computeTvRailScrollPlan({
    index: 2,
    prevIndex: -1,
    viewableIndices: viewable,
    minViewable: 0,
    maxViewable: 4,
  });
  assert.equal(plan.shouldScroll, false);
});

test("computeTvRailScrollPlan scrolls back toward start when stepping left-to-right to minViewable", () => {
  const viewable = new Set([3, 4, 5, 6, 7]);
  const plan = computeTvRailScrollPlan({
    index: 3,
    prevIndex: 4,
    viewableIndices: viewable,
    minViewable: 3,
    maxViewable: 7,
  });
  assert.equal(plan.shouldScroll, true);
  assert.ok(plan.viewPosition <= 0.4);
});

test("dedupeLatestEpisodeItems removes duplicate posters for dubbed and subbed shows", () => {
  const list = [
    { animeId: 100, name: "Blue Box", episode: 8, source: "anslayer", cover: "a.jpg" },
    { dubbedKind: "dubbed-anime", dubbedSlug: "mushoku", name: "موشوكو تينسي", episode: 63, cover: "m.jpg" },
    { animeId: 100, name: "Blue Box", episode: 7, source: "anslayer", cover: "a.jpg" },
    { dubbedKind: "dubbed-anime", dubbedSlug: "mushoku", name: "موشوكو تينسي", episode: 56, cover: "m.jpg" },
    { dubbedKind: "sd2", sd2Slug: "delfi", name: "دلفي", episode: 1, cover: "d.jpg" },
    { dubbedKind: "sd2", sd2Slug: "delfi", name: "دلفي", episode: 21, cover: "d.jpg" },
  ];
  const out = dedupeLatestEpisodeItems(list);
  assert.equal(out.length, 3);
  assert.equal(out[0].episode, 8);
  assert.equal(out[1].episode, 63);
  assert.equal(out[2].episode, 21);
});
