import test from "node:test";
import assert from "node:assert/strict";
import { getCustomListPosterLayout } from "./customListsLayoutLogic.mjs";

test("TV layout renders large easy-to-read posters from across the room", () => {
  const layout = getCustomListPosterLayout({ width: 960, height: 540, tvMode: true });
  assert.equal(layout.columns, 4);
  assert.ok(layout.cardWidth >= 200, `expected TV poster width >= 200, got ${layout.cardWidth}`);
  assert.ok(layout.posterHeight >= 290, `expected TV poster height >= 290, got ${layout.posterHeight}`);
  assert.ok(layout.miniThumbWidth >= 90);
});

test("Phone layout respects posterSize large vs normal vs compact", () => {
  const large = getCustomListPosterLayout({ width: 390, height: 844, tvMode: false, posterSize: "large" });
  const normal = getCustomListPosterLayout({ width: 390, height: 844, tvMode: false, posterSize: "normal" });
  const compact = getCustomListPosterLayout({ width: 390, height: 844, tvMode: false, posterSize: "compact" });

  assert.equal(large.columns, 2);
  assert.equal(normal.columns, 3);
  assert.ok(large.cardWidth > normal.cardWidth);
  assert.ok(large.miniThumbWidth > normal.miniThumbWidth);
  assert.ok(normal.miniThumbWidth > compact.miniThumbWidth);
});

test("Grid cards never exceed viewport inner width", () => {
  for (const [width, height, tvMode] of [[320, 640, false], [390, 844, false], [960, 540, true], [1280, 720, true]]) {
    const l = getCustomListPosterLayout({ width, height, tvMode });
    const used = l.columns * l.cardWidth + (l.columns - 1) * l.gap + l.horizontalPadding * 2;
    assert.ok(used <= width, `overflow for ${width}x${height}: used=${used}`);
  }
});
