import assert from "node:assert/strict";
import test from "node:test";
import { createKawaiiApiResolver } from "./kawaiiApiFailover.mjs";

const endpoints = [{ base: "https://kawaiianime.cc", url: "https://kawaiianime.cc/api/miruro?anilistId=999999&ep=1" }];

test("502 (unknown id/episode) does not cooldown the provider for everyone", async () => {
  let calls = 0;
  const resolver = createKawaiiApiResolver({
    fetchImpl: async () => {
      calls++;
      return calls === 1
        ? { ok: false, status: 502, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => ({ sources: [{ url: "https://cdn.example/x.mp4" }] }) };
    },
  });
  const first = await resolver.resolve({ endpoints, validate: () => null });
  assert.equal(first, null);
  // Immediately after: a healthy lookup must still reach Kawaii (no cooldown_skip).
  const attempts = [];
  const second = await resolver.resolve({
    endpoints,
    validate: (p) => p,
    onAttempt: (e) => attempts.push(e.outcome),
  });
  assert.ok(second, "second lookup should succeed right after a 502");
  assert.ok(!attempts.includes("cooldown_skip"));
});

test("real outage statuses still cooldown", async () => {
  let calls = 0;
  const resolver = createKawaiiApiResolver({
    fetchImpl: async () => { calls++; return { ok: false, status: 503, json: async () => ({}) }; },
  });
  await resolver.resolve({ endpoints, validate: () => null });
  const attempts = [];
  await resolver.resolve({ endpoints, validate: () => null, onAttempt: (e) => attempts.push(e.outcome) });
  assert.deepEqual(attempts, ["cooldown_skip"]);
  assert.equal(calls, 1);
});
