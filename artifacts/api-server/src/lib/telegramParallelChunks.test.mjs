import assert from "node:assert/strict";
import test from "node:test";

import { planTelegramChunks } from "./telegramStorageLogic.mjs";

test("plans aligned parallel chunks summing to the range length", () => {
  const chunks = planTelegramChunks({ start: 0, end: 2_000_000 - 1, chunkLength: 2_000_000, isPartial: true });
  assert.equal(chunks.reduce((a, c) => a + c.length, 0), 2_000_000);
  for (const c of chunks) {
    assert.equal(c.offset % 4096, 0);
    assert.ok(c.length <= 512 * 1024);
  }
  assert.deepEqual(chunks.map((c) => c.offset), [0, 524288, 1048576, 1572864]);
});

test("unaligned start skips only in the first chunk", () => {
  const chunks = planTelegramChunks({ start: 5000, end: 5000 + 600_000 - 1, chunkLength: 600_000, isPartial: true });
  assert.equal(chunks[0].offset, 4096);
  assert.equal(chunks[0].skip, 904);
  assert.equal(chunks[0].length, 512 * 1024 - 904);
  assert.equal(chunks[1].skip, 0);
  assert.equal(chunks.reduce((a, c) => a + c.length, 0), 600_000);
});

test("tiny and empty ranges", () => {
  assert.deepEqual(planTelegramChunks({ start: 10, end: 9, chunkLength: 0, isPartial: true }), []);
  const [only] = planTelegramChunks({ start: 10, end: 109, chunkLength: 100, isPartial: true }, 65536);
  assert.deepEqual(only, { offset: 0, skip: 10, length: 100 });
});
