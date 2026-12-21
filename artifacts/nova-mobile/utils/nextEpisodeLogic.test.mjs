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

test("sortDubbedEpisodesAscending orders by season before episode number", () => {
  const sorted = sortDubbedEpisodesAscending([
    { season: 2, number: 1 },
    { season: 1, number: 10 },
    { season: 2, number: 2 },
    { season: 1, number: 2 },
    { seasonLabel: "الموسم 3", number: 1 },
    { season: "الجزء الأول", number: 1 },
  ]);
  assert.deepEqual(
    sorted.map((x) => `${typeof x.season === "number" ? x.season : x.season ? 1 : 3}:${x.number}`),
    ["1:1", "1:2", "1:10", "2:1", "2:2", "3:1"],
  );
});

import {
  pickAutoNextDubbedSlot,
  pickAutoNextStardimaServer,
} from "./nextEpisodeLogic.mjs";

test("pickAutoNextDubbedSlot matches same server + quality first, then gracefully falls back", () => {
  const slots = [
    { key: "s1", site: "dubbed_az_1", shortName: "1", label: "السيرفر 1", quality: "1080p", state: "available" },
    { key: "s2", site: "dubbed_az_2", shortName: "2", label: "السيرفر 2", quality: "720p", state: "available" },
    { key: "s3", site: "dubbed_az_3", shortName: "3", label: "السيرفر 3", quality: "720p", state: "failed" },
  ];
  assert.equal(
    pickAutoNextDubbedSlot(slots, { autoSite: "dubbed_az_2", autoQuality: "720p" })?.key,
    "s2",
  );
  // Falls back to same quality if server 3 failed
  assert.equal(
    pickAutoNextDubbedSlot(slots, { autoSite: "dubbed_az_3", autoQuality: "720p" })?.key,
    "s2",
  );
  // Ignores checking placeholders until real slots are available
  assert.equal(
    pickAutoNextDubbedSlot([{ key: "c", site: "dubbed_az_1", quality: "1080p", state: "checking" }], {
      autoSite: "dubbed_az_1",
      autoQuality: "1080p",
    }),
    null,
  );
});

test("pickAutoNextStardimaServer matches same server_name + quality first, then falls back cleanly", () => {
  const servers = [
    { id: "10", server_name: "DoodStream", source_host: "dood.re", quality: "720P", page_url: "https://example.com/10" },
    { id: "11", server_name: "Uqload", source_host: "uqload.cx", quality: "1080P", page_url: "https://example.com/11" },
    { id: "12", server_name: "Uqload", source_host: "uqload.cx", quality: "720P", page_url: "https://example.com/12" },
  ];
  assert.equal(
    pickAutoNextStardimaServer(servers, { autoServerName: "Uqload", autoQuality: "720P" })?.id,
    "12",
  );
  assert.equal(
    pickAutoNextStardimaServer(servers, { autoServerName: "Uqload", autoQuality: "480P" })?.id,
    "11",
  );
  assert.equal(
    pickAutoNextStardimaServer(servers, { autoServerName: "MissingHost", autoQuality: "1080P" })?.id,
    "11",
  );
});
