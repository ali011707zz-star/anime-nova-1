import assert from "node:assert/strict";
import {
  buildEpisodePanelItems,
  canShowEpisodePanel,
  resolveEpisodePanelWidth,
} from "./episodePanelLogic.mjs";

// Narrow phone widths: panel leaves a visible strip of video/backdrop.
for (const width of [320, 360, 390, 412]) {
  const panel = resolveEpisodePanelWidth({ width, portrait: true });
  assert.ok(panel >= 272 && panel <= 340, `${width}: ${panel}`);
  assert.ok(panel < width, `${width}: panel must not cover whole screen`);
}
assert.equal(resolveEpisodePanelWidth({ width: 800, portrait: false }), 368);
assert.equal(resolveEpisodePanelWidth({ width: 1920, tvMode: true }), 460);

// Generated catalog uses the work poster and only invents episode numbers.
const generated = buildEpisodePanelItems({
  totalEpisodes: 3,
  currentEpisode: 2,
  currentEpisodeTitle: "عنوان معروف",
  posterUrl: "https://example.test/poster.jpg",
});
assert.deepEqual(generated.map((x) => x.episode), [1, 2, 3]);
assert.equal(generated[1].title, "عنوان معروف");
assert.ok(generated.every((x) => x.posterUrl.endsWith("poster.jpg")));

// Duplicate episode numbers across seasons stay distinct by id/selectIndex.
const seasons = buildEpisodePanelItems({
  items: [
    { id: "s1e1", episode: 1, title: "بداية", subtitle: "الموسم 1", durationMinutes: 24 },
    { id: "s2e1", episode: 1, title: "عودة", subtitle: "الموسم 2" },
    { id: "s2e1", episode: 1, title: "مكررة" },
    { episode: 0, title: "غير صالحة" },
  ],
  posterUrl: "poster",
});
assert.equal(seasons.length, 2);
assert.deepEqual(seasons.map((x) => x.id), ["s1e1", "s2e1"]);
assert.equal(seasons[0].durationMinutes, 24);
assert.equal(seasons[1].selectIndex, 1);

assert.equal(canShowEpisodePanel({ totalEpisodes: 12, hasSelectHandler: true }), true);
assert.equal(canShowEpisodePanel({ totalEpisodes: 1, hasSelectHandler: true }), false);
assert.equal(canShowEpisodePanel({ items: seasons, hasSelectHandler: false }), false);

console.log("episodePanelLogic: all tests passed");
