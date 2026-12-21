import assert from "node:assert/strict";
import test from "node:test";
import {
  airedFromAniListMeta,
  evaluateProbeSignals,
  foldProbeResults,
  planProbeEpisodes,
  shouldProbeBeyondSchedule,
} from "./episodeReleaseProbeLogic.mjs";

test("AniList schedule is a floor: releasing is bounded by next episode - 1", () => {
  assert.equal(airedFromAniListMeta({ status: "RELEASING", nextEpisode: 3, listedEpisodes: 30 }), 2);
  assert.equal(airedFromAniListMeta({ status: "RELEASING", nextEpisode: 1, listedEpisodes: 12 }), 0);
  assert.equal(airedFromAniListMeta({ status: "RELEASING", nextEpisode: 0, listedEpisodes: 12 }), 12);
});

test("not-yet-released listed total is planned, not aired", () => {
  assert.equal(airedFromAniListMeta({ status: "NOT_YET_RELEASED", nextEpisode: 1, listedEpisodes: 30 }), 0);
  assert.equal(airedFromAniListMeta({ status: "FINISHED", nextEpisode: 0, listedEpisodes: 24 }), 24);
});

test("probing only applies while the schedule can lag real releases", () => {
  assert.equal(shouldProbeBeyondSchedule({ status: "RELEASING", nextEpisode: 3 }), true);
  assert.equal(shouldProbeBeyondSchedule({ status: "RELEASING", nextEpisode: 0 }), false);
  assert.equal(shouldProbeBeyondSchedule({ status: "NOT_YET_RELEASED", nextEpisode: 1 }), true);
  assert.equal(shouldProbeBeyondSchedule({ status: "FINISHED", nextEpisode: 0 }), false);
});

test("probe plan is sequential, capped ahead and by planned total", () => {
  assert.deepEqual(planProbeEpisodes({ baseReleased: 2, listedEpisodes: 30 }), [3, 4]);
  assert.deepEqual(planProbeEpisodes({ baseReleased: 0, listedEpisodes: 30 }), [1, 2]);
  assert.deepEqual(planProbeEpisodes({ baseReleased: 29, listedEpisodes: 30 }), [30]);
  assert.deepEqual(planProbeEpisodes({ baseReleased: 30, listedEpisodes: 30 }), []);
  assert.deepEqual(planProbeEpisodes({ baseReleased: 5, listedEpisodes: 0 }), [6, 7]);
});

test("one fuzzy source alone never confirms an upcoming episode", () => {
  assert.equal(evaluateProbeSignals({ arabicSubtitle: true, sourceSites: [] }), true);
  assert.equal(evaluateProbeSignals({ arabicSubtitle: false, sourceSites: ["kawaii"] }), false);
  assert.equal(evaluateProbeSignals({ arabicSubtitle: false, sourceSites: ["kawaii", "KAWAII"] }), false);
  assert.equal(evaluateProbeSignals({ arabicSubtitle: false, sourceSites: ["kawaii", "animelek"] }), true);
  assert.equal(evaluateProbeSignals({}), false);
});

test("extension stops at the first missing episode, no phantom gaps", () => {
  assert.equal(foldProbeResults(2, [
    { episode: 3, confirmed: true },
    { episode: 4, confirmed: false },
  ]), 3);
  assert.equal(foldProbeResults(1, [
    { episode: 2, confirmed: true },
    { episode: 3, confirmed: true },
  ]), 3);
  assert.equal(foldProbeResults(2, [
    { episode: 3, confirmed: false },
    { episode: 4, confirmed: true },
  ]), 2);
  assert.equal(foldProbeResults(2, []), 2);
});
