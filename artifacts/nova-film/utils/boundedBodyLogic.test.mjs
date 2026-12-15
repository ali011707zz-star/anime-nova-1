import test from "node:test";
import assert from "node:assert/strict";
import {
  BODY_CAPS,
  BoundedBodyError,
  createConcurrencyLimiter,
  mapWithConcurrency,
  readBoundedBytes,
  readBoundedJson,
  readBoundedText,
} from "./boundedBodyLogic.mjs";

function streamResponse(chunks, headers = {}) {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
      controller.close();
    },
    cancel() { cancelled = true; },
  });
  return {
    res: new Response(body, { headers }),
    wasCancelled: () => cancelled,
  };
}

test("caps are sane per kind", () => {
  assert.ok(BODY_CAPS.m3u8 < BODY_CAPS.html);
  assert.ok(BODY_CAPS.html <= 2 * 1024 * 1024);
  assert.ok(BODY_CAPS.json <= 2 * 1024 * 1024);
});

test("reads a small body fully", async () => {
  const { res } = streamResponse(["#EXTM3U\n", "#EXT-X-ENDLIST\n"]);
  const text = await readBoundedText(res, { maxBytes: BODY_CAPS.m3u8, timeoutMs: 1000 });
  assert.match(text, /#EXTM3U/);
});

test("rejects and cancels a body over the cap", async () => {
  const big = "x".repeat(4096);
  const { res, wasCancelled } = streamResponse([big, big, big]);
  await assert.rejects(
    readBoundedText(res, { maxBytes: 1024, timeoutMs: 1000 }),
    (err) => err instanceof BoundedBodyError && err.code === "too_large",
  );
  assert.equal(wasCancelled(), true);
});

test("content-length over cap is rejected before reading", async () => {
  const { res, wasCancelled } = streamResponse(["small"], { "content-length": "99999999" });
  await assert.rejects(
    readBoundedText(res, { maxBytes: 1024, timeoutMs: 1000 }),
    (err) => err.code === "too_large",
  );
  assert.equal(wasCancelled(), true);
});

test("truncate mode returns the first bytes only (health probe)", async () => {
  const { res } = streamResponse(["a".repeat(5000)]);
  const bytes = await readBoundedBytes(res, { maxBytes: 128, timeoutMs: 1000, truncate: true });
  assert.equal(bytes.length, 128);
});

test("body deadline fires on a stalled stream", async () => {
  const body = new ReadableStream({ start() { /* never enqueues */ } });
  const res = new Response(body);
  await assert.rejects(
    readBoundedText(res, { maxBytes: 1024, timeoutMs: 300 }),
    (err) => err.code === "body_timeout",
  );
});

test("bounded JSON parses under cap and rejects over cap", async () => {
  const ok = new Response(JSON.stringify({ src: "/embed/1" }), {
    headers: { "content-type": "application/json" },
  });
  assert.equal((await readBoundedJson(ok, { timeoutMs: 1000 })).src, "/embed/1");
  const big = new Response(JSON.stringify({ pad: "y".repeat(5000) }));
  await assert.rejects(
    readBoundedJson(big, { maxBytes: 1024, timeoutMs: 1000 }),
    (err) => err.code === "too_large",
  );
});

test("concurrency limiter never exceeds its budget and keeps order", async () => {
  const limiter = createConcurrencyLimiter(2);
  let active = 0;
  let peak = 0;
  const started = [];
  await Promise.all([0, 1, 2, 3, 4].map((i) => limiter.run(async () => {
    started.push(i);
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
  })));
  assert.equal(peak, 2);
  assert.deepEqual(started, [0, 1, 2, 3, 4]);
});

test("mapWithConcurrency starts in order, caps width, keeps results", async () => {
  let active = 0;
  let peak = 0;
  const started = [];
  const out = await mapWithConcurrency([10, 20, 30, 40, 50, 60], 3, async (v) => {
    started.push(v);
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return v * 2;
  });
  assert.equal(peak, 3);
  assert.deepEqual(started.slice(0, 3), [10, 20, 30]);
  assert.deepEqual(out, [20, 40, 60, 80, 100, 120]);
});
