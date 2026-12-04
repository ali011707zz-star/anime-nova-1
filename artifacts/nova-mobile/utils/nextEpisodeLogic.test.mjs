import test from "node:test";
import assert from "node:assert/strict";
import {
  canAdvanceToNextEpisode,
  sortDubbedEpisodesAscending,
  resolveDubbedAdjacentEpisodes,
} from "./nextEpisodeLogic.mjs";

test("canAdvanceToNextEpisode allows next button when totalEps is omitted/zero and onNextEpisode is provided", () => {
  const noop = () => {};
  assert.equal(canAdvanceToNextEpisode({ onNextEpisode: noop, episode: 5, totalEps: 0 }), true);
  assert.equal(canAdvanceToNextEpisode({ onNextEpisode: noop, episode: 5, totalEps: undefined }), true);
  assert.equal(canAdvanceToNextEpisode({ onNextEpisode: undefined, episode: 5, totalEps: 10 }), false);
});

test("canAdvanceToNextEpisode respects explicit positive totalEps cap", () => {
  const noop = () => {};
  assert.equal(canAdvanceToNextEpisode({ onNextEpisode: noop, episode: 5, totalEps: 12 }), true);
  assert.equal(canAdvanceToNextEpisode({ onNextEpisode: noop, episode: 12, totalEps: 12 }), false);
});

test("resolveDubbedAdjacentEpisodes matches season+number and guarantees playerTotalEps > episodeNumber when next exists", () => {
  const list = [
    { number: 1, url: "u1", seasonLabel: "الموسم 1" },
    { number: 2, url: "u2", seasonLabel: "الموسم 1" },
    { number: 1, url: "u3", seasonLabel: "الموسم 2" },
    { number: 2, url: "u4", seasonLabel: "الموسم 2" },
  ];
  const res = resolveDubbedAdjacentEpisodes(list, {
    season: "الموسم 2",
    episodeNumber: 1,
    totalEpsParam: "2",
  });
  assert.equal(res.currentEpIndex, 2);
  assert.equal(res.nextEpRef?.url, "u4");
  assert.equal(res.prevEpRef?.url, "u2");
  assert.ok(res.playerTotalEps > 1);
  assert.equal(
    canAdvanceToNextEpisode({ onNextEpisode: () => {}, episode: 1, totalEps: res.playerTotalEps }),
    true,
  );
});

test("resolveDubbedAdjacentEpisodes handles global episode numbers exceeding per-season totalEps", () => {
  const list = [
    { number: 27, url: "u27", seasonLabel: "الموسم 2", epId: "27" },
    { number: 28, url: "u28", seasonLabel: "الموسم 2", epId: "28" },
  ];
  const res = resolveDubbedAdjacentEpisodes(list, {
    episodeId: "27",
    episodeNumber: 27,
    totalEpsParam: "2",
  });
  assert.equal(res.nextEpRef?.number, 28);
  assert.equal(res.playerTotalEps, 28);
  assert.equal(
    canAdvanceToNextEpisode({ onNextEpisode: () => {}, episode: 27, totalEps: res.playerTotalEps }),
    true,
  );
});

test("sortDubbedEpisodesAscending normalizes descending provider episode lists", () => {
  const sorted = sortDubbedEpisodesAscending([{ number: 10 }, { number: 2 }, { number: 1 }]);
  assert.deepEqual(sorted.map((x) => x.number), [1, 2, 10]);
});
