import test from "node:test";
import assert from "node:assert/strict";
import {
  clampReportedBytes,
  resolveRestoredNativeId,
  shouldResetProgressForSourceChange,
  canFinalizeStalledFileOnDisk,
} from "./downloadRecoveryLogic.mjs";

test("clampReportedBytes prevents 75.8 MB / 75.5 MB overshoot display", () => {
  assert.equal(clampReportedBytes(75_800_000, 75_500_000), 75_500_000);
  assert.equal(clampReportedBytes(40_000_000, 75_500_000), 40_000_000);
  assert.equal(clampReportedBytes(40_000_000, 0), 40_000_000);
  assert.equal(clampReportedBytes(-500, 1000), 0);
});

test("resolveRestoredNativeId preserves original appId after server fallback", () => {
  assert.equal(
    resolveRestoredNativeId("97940_ep53_360p_servera", "97940_ep53_360p_serverb"),
    "97940_ep53_360p_servera",
  );
  assert.equal(resolveRestoredNativeId("", "97940_ep53_360p_serverb"), "97940_ep53_360p_serverb");
});

test("shouldResetProgressForSourceChange resets when server or quality changes, keeps on same-server renewal", () => {
  assert.equal(
    shouldResetProgressForSourceChange({
      prevSite: "AnimeRift",
      nextSite: "AnimeRift",
      prevQuality: "360p SD",
      nextQuality: "360p SD",
    }),
    false,
  );
  assert.equal(
    shouldResetProgressForSourceChange({
      prevSite: "AnimeRift",
      nextSite: "KawaiiAnime",
      prevQuality: "360p SD",
      nextQuality: "360p SD",
    }),
    true,
  );
  assert.equal(
    shouldResetProgressForSourceChange({
      prevSite: "AnimeRift",
      nextSite: "AnimeRift",
      prevQuality: "720p HD",
      nextQuality: "360p SD",
    }),
    true,
  );
});

test("canFinalizeStalledFileOnDisk detects already-completed file at 99%+", () => {
  assert.equal(canFinalizeStalledFileOnDisk({ diskBytes: 75_400_000, totalBytes: 75_500_000 }), true);
  assert.equal(canFinalizeStalledFileOnDisk({ diskBytes: 60_000_000, totalBytes: 75_500_000 }), false);
  assert.equal(canFinalizeStalledFileOnDisk({ diskBytes: 100_000, totalBytes: 100_000 }), false);
});
