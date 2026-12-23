import assert from "node:assert";
import { orderSessionSources, sessionStartIndex } from "./playbackRoutingLogic.mjs";

const dead = { id: "vs", verified: false };
const alive = { id: "eb", verified: true };
const unknown = { id: "cb" };

// Tapped proven-dead server + proven-alive alternative: session starts
// with the alive one, tapped server stays second (never removed).
assert.deepEqual(orderSessionSources([dead, unknown, alive], 0).map((s) => s.id), ["eb", "vs", "cb"]);
assert.equal(sessionStartIndex([dead, unknown, alive], 0), 2);
// Tapped alive or unknown: exact tapped order preserved.
assert.deepEqual(orderSessionSources([dead, alive], 1).map((s) => s.id), ["eb", "vs"]);
assert.deepEqual(orderSessionSources([unknown, alive], 0).map((s) => s.id), ["cb", "eb"]);
assert.equal(sessionStartIndex([unknown, alive], 0), 0);
// Proven-dead with no proven-alive alternative: tapped order preserved.
assert.deepEqual(orderSessionSources([dead, unknown], 0).map((s) => s.id), ["vs", "cb"]);
assert.equal(sessionStartIndex([dead, unknown], 0), 0);
// Out-of-range pick: list unchanged.
assert.deepEqual(orderSessionSources([dead, alive], 5).map((s) => s.id), ["vs", "eb"]);
console.log("playbackRoutingLogic: all tests passed");
