import test from "node:test";
import assert from "node:assert/strict";
import {
  isPhoneDirectSite,
  resolveSiteTimeoutMs,
  pickNextCrossSiteFallback,
} from "./playbackPipelineLogic.mjs";

test("resolveSiteTimeoutMs respects shorter per-site timeouts instead of clamping to 60s", () => {
  const map = { anifox: 14_000, nova_tg: 10_000, animewitcher: 28_000 };
  assert.equal(resolveSiteTimeoutMs("anifox", map, 30_000), 14_000);
  assert.equal(resolveSiteTimeoutMs("nova_tg", map, 30_000), 10_000);
  assert.equal(resolveSiteTimeoutMs("unknown_site", map, 30_000), 30_000);
});

test("isPhoneDirectSite identifies FX, AX/NV, AD1, and Donghua correctly", () => {
  assert.equal(isPhoneDirectSite("anifox"), true);
  assert.equal(isPhoneDirectSite("animerift_cr2"), true);
  assert.equal(isPhoneDirectSite("animewitcher"), false);
  assert.equal(isPhoneDirectSite("megaplay"), false);
});

test("pickNextCrossSiteFallback selects next ordered active server in same quality and caps hops", () => {
  const slots = {
    animerift_cr2: { "720p": { serverCount: 1 } },
    anifox: { "720p": { serverCount: 3 } },
    animewitcher: { "720p": { serverCount: 1 } },
    megaplay: { "720p": { serverCount: 1 } },
  };
  const order = ["nova_tg", "animerift_cr2", "anifox", "animewitcher", "megaplay"];

  const next1 = pickNextCrossSiteFallback({
    failedSite: "animerift_cr2",
    quality: "720p",
    availableSlots: slots,
    triedSites: [],
    pickerOrder: order,
    maxHops: 2,
  });
  assert.equal(next1, "anifox");

  const next2 = pickNextCrossSiteFallback({
    failedSite: "anifox",
    quality: "720p",
    availableSlots: slots,
    triedSites: ["animerift_cr2"],
    pickerOrder: order,
    maxHops: 2,
  });
  assert.equal(next2, "animewitcher");

  // Cap reached (already tried 3 sites -> stops!)
  const next3 = pickNextCrossSiteFallback({
    failedSite: "animewitcher",
    quality: "720p",
    availableSlots: slots,
    triedSites: ["animerift_cr2", "anifox"],
    pickerOrder: order,
    maxHops: 2,
  });
  assert.equal(next3, null);
});
