import test from "node:test";
import assert from "node:assert/strict";
import {
  computeTvRailScrollPlan,
  dedupeLatestEpisodeItems,
  computeTvFocusRingMetrics,
  shouldRenderJsTvFocusRing,
  resolveTvFirstKeyAction,
  selectBestTvFocusTarget,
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

test("computeTvFocusRingMetrics produces glowing golden dark-theme ring and warm light-theme ring", () => {
  const darkBtn = computeTvFocusRingMetrics({ height: 44, isWhite: false });
  assert.equal(darkBtn.borderColor, "#FACC15");
  assert.equal(darkBtn.scale, 1.035);
  assert.ok(darkBtn.elevation >= 8);

  const darkCard = computeTvFocusRingMetrics({ height: 220, isWhite: false });
  assert.equal(darkCard.scale, 1.02);

  const lightBtn = computeTvFocusRingMetrics({ height: 44, isWhite: true });
  assert.equal(lightBtn.borderColor, "#EA580C");
});

test("shouldRenderJsTvFocusRing falls back to JS golden ring when native ring did not apply", () => {
  assert.equal(shouldRenderJsTvFocusRing({ tvMode: true, nativeRing: true, focused: true, nativeRingAppliedForView: true }), false);
  assert.equal(shouldRenderJsTvFocusRing({ tvMode: true, nativeRing: true, focused: true, nativeRingAppliedForView: false }), true);
  assert.equal(shouldRenderJsTvFocusRing({ tvMode: true, nativeRing: false, focused: true }), true);
  assert.equal(shouldRenderJsTvFocusRing({ tvMode: false, nativeRing: false, focused: true }), false);
});

test("resolveTvFirstKeyAction recovers focus immediately on first D-pad/OK press when unfocused", () => {
  assert.equal(resolveTvFirstKeyAction({ hasFocusedTarget: false, isDirectionalKey: true }), "recover_and_consume");
  assert.equal(resolveTvFirstKeyAction({ hasFocusedTarget: false, isConfirmKey: true }), "recover_and_consume");
  assert.equal(resolveTvFirstKeyAction({ hasFocusedTarget: true, isDirectionalKey: true }), "dispatch_normal");
});

test("selectBestTvFocusTarget prioritizes active modal and preferred primary targets", () => {
  const pick = selectBestTvFocusTarget([
    { id: "header", headerAction: true },
    { id: "hero", preferred: true },
    { id: "modal-ok", inActiveModal: true, primaryAction: true },
    { id: "disabled", inActiveModal: true, preferred: true, disabled: true },
  ]);
  assert.equal(pick?.id, "modal-ok");
});

import { simulateTvVerticalFocusPath } from "./tvNavigationLogic.mjs";

test("home TV focus path: hero down through every section to last row, then back up, no trap", () => {
  // Geometry mirrors Nova Film home on TV after the fix: header actions,
  // hero CTA, continue row, then three tabbed sections
  // (see-all -> tab chip -> poster rail) each, tab bar at the bottom.
  const rows = [
    ["header-menu", 40, 88, 60],
    ["hero-watch", 330, 376, 760],
    ["hero-details", 330, 376, 560],
    ["continue-see-all", 420, 454, 880],
    ["continue-card", 466, 560, 760],
    ["movies-see-all", 600, 634, 880],
    ["movies-chip", 646, 680, 760],
    ["movies-poster", 692, 900, 760],
    ["series-see-all", 940, 974, 880],
    ["series-chip", 986, 1020, 760],
    ["series-poster", 1032, 1240, 760],
    ["animation-see-all", 1280, 1314, 880],
    ["animation-chip", 1326, 1360, 760],
    ["animation-poster", 1372, 1580, 760],
    ["tab-home", 1620, 1662, 760],
  ].map(([id, top, bottom, centerX]) => ({ id, top, bottom, centerX }));
  const down = simulateTvVerticalFocusPath(rows, "hero-watch", "down");
  assert.deepEqual(down, [
    "hero-watch", "continue-see-all", "continue-card",
    "movies-see-all", "movies-chip", "movies-poster",
    "series-see-all", "series-chip", "series-poster",
    "animation-see-all", "animation-chip", "animation-poster",
    "tab-home",
  ]);
  const up = simulateTvVerticalFocusPath(rows, "animation-poster", "up");
  assert.equal(up[up.length - 1], "header-menu");
  assert.ok(up.includes("hero-watch"));
});

test("grid TV focus path: header chips down into poster grid rows and back", () => {
  const rows = [
    ["chip-all", 120, 156, 800],
    ["poster-r1", 180, 420, 800],
    ["poster-r2", 440, 680, 800],
    ["poster-r3", 700, 940, 800],
    ["tab-home", 980, 1022, 800],
  ].map(([id, top, bottom, centerX]) => ({ id, top, bottom, centerX }));
  assert.deepEqual(simulateTvVerticalFocusPath(rows, "chip-all", "down"),
    ["chip-all", "poster-r1", "poster-r2", "poster-r3", "tab-home"]);
  assert.deepEqual(simulateTvVerticalFocusPath(rows, "poster-r3", "up"),
    ["poster-r3", "poster-r2", "poster-r1", "chip-all"]);
});

test("detail/settings TV focus path: actions down through rows, no dead end mid-page", () => {
  const rows = [
    ["back", 40, 84, 900],
    ["play", 420, 472, 760],
    ["detail-tabs", 520, 564, 760],
    ["episode-1", 600, 668, 760],
    ["episode-2", 680, 748, 760],
    ["similar-poster", 800, 1010, 760],
  ].map(([id, top, bottom, centerX]) => ({ id, top, bottom, centerX }));
  const down = simulateTvVerticalFocusPath(rows, "play", "down");
  assert.deepEqual(down, ["play", "detail-tabs", "episode-1", "episode-2", "similar-poster"]);
});
