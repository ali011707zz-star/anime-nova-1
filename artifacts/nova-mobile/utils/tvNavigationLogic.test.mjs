import test from "node:test";
import assert from "node:assert/strict";
import {
  computeTvRailScrollPlan,
  dedupeLatestEpisodeItems,
  computeTvFocusRingMetrics,
  shouldRenderJsTvFocusRing,
  resolveTvFirstKeyAction,
  selectBestTvFocusTarget,
  computeTvGridFocusTargets,
  computeTvGridScrollPlan,
  resolveGridColumnDirection,
  computeTvHorizontalRailFocusTargets,
  computeTvGridNativeNextFocus,
  computeTvRailNativeNextFocus,
  shouldSkipJsTvListScroll,
  resolveTvNativeFocusSync,
  chunkItemsIntoRows,
  shouldAcceptJsTvFocusEvent,
  shouldAutoReloadOta,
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
  assert.ok(plan.viewPosition >= 0.5 && plan.viewPosition <= 0.85);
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

test("edge landing from another row (prevIndex -1) pulls the card inward at both edges", () => {
  const viewable = new Set([3, 4, 5, 6, 7]);
  // Far-left edge (RTL high index) entered vertically: must scroll inward
  const left = computeTvRailScrollPlan({ index: 7, prevIndex: -1, viewableIndices: viewable, minViewable: 3, maxViewable: 7 });
  assert.equal(left.shouldScroll, true);
  assert.ok(left.viewPosition >= 0.5 && left.viewPosition <= 0.85);
  // Far-right edge entered vertically: must scroll inward the other way
  const right = computeTvRailScrollPlan({ index: 3, prevIndex: -1, viewableIndices: viewable, minViewable: 3, maxViewable: 7 });
  assert.equal(right.shouldScroll, true);
  assert.ok(right.viewPosition <= 0.4);
  // Interior landing stays steady
  const mid = computeTvRailScrollPlan({ index: 5, prevIndex: -1, viewableIndices: viewable, minViewable: 3, maxViewable: 7 });
  assert.equal(mid.shouldScroll, false);
});

test("remote simulation: latest rail full traverse, both edges, and return", () => {
  // Simulate a 24-card RTL rail, 5 fully viewable at a time. Every focus
  // step must either be safely interior or produce a scroll plan that
  // reveals the next card; no step may leave the ring clipped at an edge.
  const total = 24;
  const visibleCount = 5;
  let minV = 0;
  let prev = -1;
  const step = (index) => {
    const maxV = Math.min(total - 1, minV + visibleCount - 1);
    const viewable = new Set();
    for (let i = minV; i <= maxV; i++) viewable.add(i);
    const plan = computeTvRailScrollPlan({ index, prevIndex: prev, viewableIndices: viewable, minViewable: minV, maxViewable: maxV });
    if (plan.shouldScroll) {
      // Approximate the list settling with the focused card at viewPosition
      minV = Math.max(0, Math.min(total - visibleCount, Math.round(index - plan.viewPosition * (visibleCount - 1))));
    }
    prev = index;
    return plan;
  };
  // Enter from the row above onto the first card, traverse to far left
  for (let i = 0; i < total; i++) {
    const plan = step(i);
    assert.ok(i === 0 || plan.shouldScroll || (i > minV && i < minV + visibleCount - 1), `step ${i} clipped`);
  }
  // At the true far-left edge, further left presses keep focus (no wrap/jump)
  const atEdge = step(total - 1);
  assert.ok(!atEdge.shouldScroll || atEdge.viewPosition >= 0.5);
  // Traverse back to far right
  for (let i = total - 2; i >= 0; i--) {
    const plan = step(i);
    assert.ok(plan.shouldScroll || i === 0 || (i > minV && i < minV + visibleCount - 1), `return step ${i} clipped`);
  }
  assert.equal(minV, 0);
});

test("remote simulation: latest grid (6 columns) vertical traverse keeps focused row revealed", () => {
  const columns = 6;
  const total = 36;
  const visibleRows = 2;
  let minRow = 0;
  let prev = -1;
  for (let row = 0; row < total / columns; row++) {
    const index = row * columns; // first card of each row, moving down
    const minV = minRow * columns;
    const maxV = Math.min(total - 1, (minRow + visibleRows) * columns - 1);
    const viewable = new Set();
    for (let i = minV; i <= maxV; i++) viewable.add(i);
    const plan = computeTvRailScrollPlan({ index, prevIndex: prev, viewableIndices: viewable, minViewable: minV, maxViewable: maxV });
    if (plan.shouldScroll) {
      minRow = Math.max(0, Math.min(total / columns - visibleRows, Math.round(row - plan.viewPosition * (visibleRows - 1))));
    }
    prev = index;
    assert.ok(row >= minRow && row < minRow + visibleRows, `row ${row} not revealed (minRow ${minRow})`);
  }
});


test("poster grid RTL: right/left stay in row, up/down change row, edges stay put", () => {
  assert.deepEqual(computeTvGridFocusTargets({ index: 8, count: 36, columns: 6 }), { right: 7, left: 9, up: 2, down: 14 });
  assert.deepEqual(computeTvGridFocusTargets({ index: 0, count: 36, columns: 6 }), { right: 0, left: 1, up: null, down: 6 });
  assert.deepEqual(computeTvGridFocusTargets({ index: 5, count: 36, columns: 6 }), { right: 4, left: 5, up: null, down: 11 });
  assert.equal(computeTvGridFocusTargets({ index: 35, count: 36, columns: 6 }).down, 35);
  assert.equal(computeTvGridFocusTargets({ index: 11, count: 14, columns: 6 }).down, 13);
  assert.equal(computeTvGridFocusTargets({ index: 13, count: 14, columns: 6 }).left, 13);
  assert.deepEqual(computeTvGridFocusTargets({ index: 8, count: 36, columns: 6, rtl: false }), { right: 9, left: 7, up: 2, down: 14 });
  assert.deepEqual(computeTvGridFocusTargets({ index: 99, count: 36, columns: 6 }), { right: null, left: null, up: null, down: null });
});

test("remote simulation: browse poster grid traverse never drops a row on left/right", () => {
  const columns = 6; const count = 36; let index = 0;
  const press = (dir) => { index = computeTvGridFocusTargets({ index, count, columns })[dir] ?? index; };
  for (let n = 0; n < columns; n++) press("left");
  assert.equal(index, 5);
  press("down"); assert.equal(index, 11);
  for (let n = 0; n < columns; n++) press("right");
  assert.equal(index, 6);
  press("up"); assert.equal(index, 0);
});

test("poster grid scroll: left/right inside a row never scrolls, row change scrolls by ROW not item", () => {
  const columns = 5;
  const viewable = new Set(Array.from({ length: 15 }, (_, i) => i)); // rows 0-2 fully viewable
  // Donghua regression: pressing left across row 0 (0->1->...->4) must not scroll at all.
  for (let i = 1; i < columns; i++) {
    assert.deepEqual(
      computeTvGridScrollPlan({ index: i, prevIndex: i - 1, columns, viewableIndices: viewable }),
      { shouldScroll: false, row: 0, viewPosition: 0.35 },
    );
  }
  // Down into a fully viewable row: no scroll.
  assert.equal(computeTvGridScrollPlan({ index: 7, prevIndex: 2, columns, viewableIndices: viewable }).shouldScroll, false);
  // Down to row 3 (below viewable rows): scroll to ROW 3, never item index 17.
  assert.deepEqual(
    computeTvGridScrollPlan({ index: 17, prevIndex: 12, columns, viewableIndices: viewable }),
    { shouldScroll: true, row: 3, viewPosition: 0.04 },
  );
  // Up above viewable rows scrolls to that row near the top.
  const lower = new Set(Array.from({ length: 15 }, (_, i) => i + 15));
  assert.deepEqual(
    computeTvGridScrollPlan({ index: 12, prevIndex: 17, columns, viewableIndices: lower }),
    { shouldScroll: true, row: 2, viewPosition: 0.04 },
  );
});

test("remote simulation: donghua grid left presses stay in row 0 with zero vertical scroll", () => {
  const columns = 5; const count = 30;
  const viewable = new Set(Array.from({ length: 15 }, (_, i) => i));
  let index = 0; let scrolls = 0;
  for (let n = 0; n < 10; n++) {
    const prev = index;
    index = computeTvGridFocusTargets({ index, count, columns }).left ?? index;
    if (computeTvGridScrollPlan({ index, prevIndex: prev, columns, viewableIndices: viewable }).shouldScroll) scrolls++;
  }
  assert.equal(index, 4); // edge stays put, never drops to row below
  assert.equal(scrolls, 0);
});

test("resolveGridColumnDirection keeps visual RTL on both English and Arabic TVs", () => {
  assert.equal(resolveGridColumnDirection(false), "row-reverse");
  assert.equal(resolveGridColumnDirection(true), "row");
});

test("computeTvHorizontalRailFocusTargets locks edges and moves strictly in-row (RTL & LTR)", () => {
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: 0, count: 14, rtl: true }), { right: 0, left: 1 });
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: 5, count: 14, rtl: true }), { right: 4, left: 6 });
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: 13, count: 14, rtl: true }), { right: 12, left: 13 });
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: 0, count: 1, rtl: true }), { right: 0, left: 0 });
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: 0, count: 6, rtl: false }), { right: 1, left: 0 });
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: 5, count: 6, rtl: false }), { right: 5, left: 4 });
  assert.deepEqual(computeTvHorizontalRailFocusTargets({ index: -1, count: 6, rtl: true }), { right: null, left: null });
});

test("computeTvGridNativeNextFocus produces deterministic Android nextFocus* handles (never drops row on Right/Left)", () => {
  const handles = {};
  for (let i = 0; i < 18; i++) handles[i] = 1000 + i;

  // Row 0 rightmost card (index 0): Right clamps to self (1000), Left goes to 1001, Up is -1 (header), Down goes to row 1 col 0 (1006)
  assert.deepEqual(
    computeTvGridNativeNextFocus({ index: 0, count: 18, columns: 6, handles, rtl: true }),
    { nextFocusRight: 1000, nextFocusLeft: 1001, nextFocusUp: -1, nextFocusDown: 1006 },
  );

  // Row 1 interior card (index 8): Right -> 1007 (same row!), Left -> 1009 (same row!), Up -> 1002, Down -> 1014
  assert.deepEqual(
    computeTvGridNativeNextFocus({ index: 8, count: 18, columns: 6, handles, rtl: true }),
    { nextFocusRight: 1007, nextFocusLeft: 1009, nextFocusUp: 1002, nextFocusDown: 1014 },
  );

  // Row 0 leftmost card (index 5): Left clamps to self (1005), Right -> 1004, never drops to row 1 on Left/Right!
  assert.deepEqual(
    computeTvGridNativeNextFocus({ index: 5, count: 18, columns: 6, handles, rtl: true }),
    { nextFocusRight: 1004, nextFocusLeft: 1005, nextFocusUp: -1, nextFocusDown: 1011 },
  );

  // Unmounted row below returns -1 for nextFocusDown while keeping horizontal locked in-row
  const partialHandles = { 0: 200, 1: 201, 2: 202, 3: 203, 4: 204, 5: 205 };
  assert.deepEqual(
    computeTvGridNativeNextFocus({ index: 2, count: 30, columns: 6, handles: partialHandles, rtl: true }),
    { nextFocusRight: 201, nextFocusLeft: 203, nextFocusUp: -1, nextFocusDown: -1 },
  );
});

test("remote simulation: Browse 6-col RTL native handles traverse right across any row without ever jumping down", () => {
  const columns = 6;
  const count = 30;
  const handles = {};
  const tagToIndex = new Map();
  for (let i = 0; i < count; i++) {
    handles[i] = 500 + i;
    tagToIndex.set(500 + i, i);
  }
  // Start at leftmost card of row 1 (index 11) and press RIGHT 10 times
  let cur = 11;
  for (let step = 0; step < 10; step++) {
    const props = computeTvGridNativeNextFocus({ index: cur, count, columns, handles, rtl: true });
    const nextIdx = tagToIndex.get(props.nextFocusRight);
    assert.ok(nextIdx !== undefined, "nextFocusRight must always resolve to a mounted card in the same row");
    assert.equal(Math.floor(nextIdx / columns), 1, "pressing RIGHT must NEVER leave row 1");
    cur = nextIdx;
  }
  assert.equal(cur, 6); // clamped cleanly at rightmost card of row 1
});

test("computeTvRailNativeNextFocus wires horizontal Home rail & Browse header handles cleanly", () => {
  const handles = { 0: 300, 1: 301, 2: 302, 3: 303 };
  assert.deepEqual(computeTvRailNativeNextFocus({ index: 0, count: 4, handles, rtl: true }), {
    nextFocusRight: 300,
    nextFocusLeft: 301,
  });
  assert.deepEqual(computeTvRailNativeNextFocus({ index: 2, count: 4, handles, rtl: true }), {
    nextFocusRight: 301,
    nextFocusLeft: 303,
  });
  assert.deepEqual(computeTvRailNativeNextFocus({ index: 3, count: 4, handles, rtl: true }), {
    nextFocusRight: 302,
    nextFocusLeft: 303,
  });
});

test("shouldSkipJsTvListScroll prevents double-scroll fight on native Android TV", () => {
  assert.equal(shouldSkipJsTvListScroll({ platformOs: "android", nativeKeyBridge: true, nativeRingActive: false }), true);
  assert.equal(shouldSkipJsTvListScroll({ platformOs: "android", nativeKeyBridge: false, nativeRingActive: true }), true);
  assert.equal(shouldSkipJsTvListScroll({ platformOs: "android", nativeKeyBridge: false, nativeRingActive: false }), false);
  assert.equal(shouldSkipJsTvListScroll({ platformOs: "ios", nativeKeyBridge: true, nativeRingActive: true }), false);
});

test("resolveTvNativeFocusSync activates new native tag immediately and guards transient clears", () => {
  // Moving focus from tag 101 to tag 102 clears 101 and immediately activates 102
  assert.deepEqual(
    resolveTvNativeFocusSync({ nextTag: 102, activeTag: 101, lastJsFocusAt: 1000, now: 1020 }),
    { shouldClearActive: true, activateTag: 102 },
  );
  // Same tag re-emitted does not clear active focus, still ensures activation
  assert.deepEqual(
    resolveTvNativeFocusSync({ nextTag: 102, activeTag: 102, lastJsFocusAt: 1000, now: 1020 }),
    { shouldClearActive: false, activateTag: 102 },
  );
  // Transient null within 150ms grace window does NOT wipe visible focus ring
  assert.deepEqual(
    resolveTvNativeFocusSync({ nextTag: null, activeTag: 102, lastJsFocusAt: 1000, now: 1080, graceMs: 150 }),
    { shouldClearActive: false, activateTag: null },
  );
  // Null after grace window cleanly clears active focus
  assert.deepEqual(
    resolveTvNativeFocusSync({ nextTag: null, activeTag: 102, lastJsFocusAt: 1000, now: 1300, graceMs: 150 }),
    { shouldClearActive: true, activateTag: null },
  );
});

test("chunkItemsIntoRows splits flat Browse grid cleanly into row-locked TV horizontal rows", () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ id: i + 1 }));
  const rows = chunkItemsIntoRows(items, 6);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].map((x) => x.id), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(rows[1].map((x) => x.id), [7, 8, 9, 10, 11, 12]);
  assert.deepEqual(rows[2].map((x) => x.id), [13, 14]);
  assert.deepEqual(chunkItemsIntoRows([], 6), []);
  assert.deepEqual(chunkItemsIntoRows(null, 6), []);
});

test("shouldAcceptJsTvFocusEvent rejects stale async RN onFocus when native TV focus moved", () => {
  // Native ring active, Android focus already moved to view 202, stale JS event arrives for 201 -> reject
  assert.equal(
    shouldAcceptJsTvFocusEvent({ viewTag: 201, lastNativeFocusTag: 202, nativeRingActive: true }),
    false,
  );
  // Matching viewTag -> accept
  assert.equal(
    shouldAcceptJsTvFocusEvent({ viewTag: 202, lastNativeFocusTag: 202, nativeRingActive: true }),
    true,
  );
  // Native ring inactive (e.g. legacy Android 5 / web) -> always accept JS focus
  assert.equal(
    shouldAcceptJsTvFocusEvent({ viewTag: 201, lastNativeFocusTag: 202, nativeRingActive: false }),
    true,
  );
  // Native focus not yet reported -> accept
  assert.equal(
    shouldAcceptJsTvFocusEvent({ viewTag: 201, lastNativeFocusTag: null, nativeRingActive: true }),
    true,
  );
});

test("shouldAutoReloadOta never interrupts startup or short resumes and defers during video/reader", () => {
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: false, pathname: "/(tabs)" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/", trigger: "startup" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/", trigger: "exit-media" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/", trigger: "resume", backgroundDurationMs: 30_000 }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/", trigger: "resume", backgroundDurationMs: 6 * 60 * 1000 }), true);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/(tabs)/browse" }), true);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/anime/21" }), true);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/watch" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/watch/123" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/player" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/cinema" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/reader/45" }), false);
  assert.equal(shouldAutoReloadOta({ isUpdateFetched: true, pathname: "/party/room1" }), false);
});
