import test from "node:test";
import assert from "node:assert/strict";
import { selectSd2HlsVariant } from "./stardimaV2Source.js";

test("SD2 variant choice ignores playlist order and respects target height", () => {
  const variants = [
    { uri: "low.m3u8", bandwidth: 400_000, height: 360 },
    { uri: "full.m3u8", bandwidth: 4_500_000, height: 1080 },
    { uri: "hd.m3u8", bandwidth: 1_800_000, height: 720 },
  ];
  assert.equal(selectSd2HlsVariant(variants, "720p")?.uri, "hd.m3u8");
  assert.equal(selectSd2HlsVariant(variants, "1080p")?.uri, "full.m3u8");
});

test("SD2 variant choice uses bandwidth when resolution is absent", () => {
  const variants = [
    { uri: "first-low.m3u8", bandwidth: 300_000, height: 0 },
    { uri: "hd.m3u8", bandwidth: 1_600_000, height: 0 },
    { uri: "full.m3u8", bandwidth: 5_000_000, height: 0 },
  ];
  assert.equal(selectSd2HlsVariant(variants, "720p")?.uri, "hd.m3u8");
});

test("SD2 variant choice falls back to smallest above target", () => {
  const variants = [
    { uri: "full.m3u8", bandwidth: 4_500_000, height: 1080 },
    { uri: "uhd.m3u8", bandwidth: 9_000_000, height: 2160 },
  ];
  assert.equal(selectSd2HlsVariant(variants, "720p")?.uri, "full.m3u8");
  assert.equal(selectSd2HlsVariant([], "720p"), null);
});
