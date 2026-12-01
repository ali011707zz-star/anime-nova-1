import test from "node:test";
import assert from "node:assert/strict";
import {
  isPhoneOnlySite,
  hasServerAvailabilityRows,
  shouldUseCachedHintsAsComplete,
  shouldCacheAvailabilityHints,
  shouldAutoRetryServerAvailability,
} from "./availabilityStreamLogic.mjs";

test("phone-only AX/NV hints never count as complete server availability", () => {
  const phoneOnlySlots = {
    animerift_cr2: { "1080p": { serverCount: 1 } },
    animerift_bbz: { "720p": { serverCount: 1 } },
  };
  assert.equal(isPhoneOnlySite("animerift_cr2"), true);
  assert.equal(isPhoneOnlySite("kawaii"), false);
  assert.equal(hasServerAvailabilityRows(phoneOnlySlots), false);
  assert.equal(shouldUseCachedHintsAsComplete(phoneOnlySlots), false);
});

test("auto-retry still fires when server stream fails even if AX/NV already loaded from phone", () => {
  assert.equal(
    shouldAutoRetryServerAvailability({
      receivedServerRow: false,
      timedOut: false,
      requestFailed: true,
      alreadyRetried: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoRetryServerAvailability({
      receivedServerRow: true,
      timedOut: false,
      requestFailed: true,
      alreadyRetried: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoRetryServerAvailability({
      receivedServerRow: false,
      timedOut: true,
      requestFailed: false,
      alreadyRetried: true,
    }),
    false,
  );
});

test("availability hint cache is never poisoned with phone-only AX/NV after a failed stream", () => {
  const phoneOnlySlots = {
    animerift_cr2: { "1080p": { serverCount: 1 } },
    animerift_bbz: { "1080p": { serverCount: 1 } },
  };
  assert.equal(
    shouldCacheAvailabilityHints({
      sawDone: false,
      requestFailed: true,
      timedOut: false,
      receivedServerRow: false,
      slots: phoneOnlySlots,
    }),
    false,
  );
  assert.equal(
    shouldCacheAvailabilityHints({
      sawDone: true,
      requestFailed: false,
      timedOut: false,
      receivedServerRow: false,
      slots: phoneOnlySlots,
    }),
    false,
  );
  const fullSlots = {
    ...phoneOnlySlots,
    kawaii: { "1080p": { serverCount: 1 } },
    animewitcher: { "1080p": { serverCount: 1 } },
  };
  assert.equal(
    shouldCacheAvailabilityHints({
      sawDone: true,
      requestFailed: false,
      timedOut: false,
      receivedServerRow: true,
      slots: fullSlots,
    }),
    true,
  );
  assert.equal(shouldUseCachedHintsAsComplete(fullSlots), true);
});
