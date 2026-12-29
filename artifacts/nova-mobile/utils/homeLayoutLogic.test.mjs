import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HOME_SECTIONS,
  createDefaultHomeLayout,
  normalizeHomeLayout,
  moveHomeSection,
  toggleHomeSection,
  isHomeSectionVisible,
  orderHomeItems,
} from "./homeLayoutLogic.mjs";

test("normalizeHomeLayout appends newly introduced sections and strips unknown IDs", () => {
  const normalized = normalizeHomeLayout([
    { id: "latestNews", visible: false },
    { id: "unknownSection", visible: true },
    { id: "continue", visible: true },
  ]);
  assert.equal(normalized.length, DEFAULT_HOME_SECTIONS.length);
  assert.equal(normalized[0].id, "latestNews");
  assert.equal(normalized[0].visible, false);
  assert.equal(normalized[1].id, "continue");
  assert.equal(normalized.some((x) => x.id === "unknownSection"), false);
});

test("toggleHomeSection prevents hiding the last visible section", () => {
  let layout = createDefaultHomeLayout().map((s, i) => ({ ...s, visible: i === 0 }));
  const after = toggleHomeSection(layout, layout[0].id);
  assert.equal(after.filter((s) => s.visible).length, 1);
  assert.equal(isHomeSectionVisible(after, layout[0].id), true);
});

test("moveHomeSection reorders sections without mutation", () => {
  const base = createDefaultHomeLayout();
  const moved = moveHomeSection(base, "todayEps", "up");
  assert.equal(moved[1].id, "todayEps");
  assert.equal(moved[2].id, "continue");
  assert.equal(base[1].id, "continue");
});

test("orderHomeItems respects visibility and custom order", () => {
  let layout = createDefaultHomeLayout();
  layout = toggleHomeSection(layout, "latestNews");
  layout = moveHomeSection(layout, "animeUnified", "up");
  layout = moveHomeSection(layout, "animeUnified", "up");
  const ordered = orderHomeItems(
    [
      { kind: "continue", key: "continue" },
      { kind: "todayEps", key: "todayEps" },
      { kind: "dubbedUnified", key: "dubbedUnified" },
      { kind: "mangaUnified", key: "mangaUnified" },
      { kind: "animeUnified", key: "animeUnified" },
      { kind: "latestNews", key: "latestNews" },
    ],
    layout,
  );
  assert.equal(ordered.some((s) => s.kind === "latestNews"), false);
  assert.ok(ordered.findIndex((s) => s.kind === "animeUnified") < ordered.findIndex((s) => s.kind === "dubbedUnified"));
});
