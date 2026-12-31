import test from "node:test";
import assert from "node:assert/strict";
import {
  TELEGRAM_ANNOUNCEMENT_COOLDOWN_MS,
  shouldShowTelegramAnnouncement,
} from "./telegramAnnouncementPolicy.mjs";

test("shows Telegram announcement on first launch or missing timestamp", () => {
  assert.equal(shouldShowTelegramAnnouncement({ lastShownAt: null, now: 1_000_000 }), true);
  assert.equal(shouldShowTelegramAnnouncement({ lastShownAt: "", now: 1_000_000 }), true);
  assert.equal(shouldShowTelegramAnnouncement({ lastShownAt: "bad", now: 1_000_000 }), true);
});

test("suppresses Telegram announcement within 24 hours and allows once a full day passes", () => {
  const base = 1_750_000_000_000;
  assert.equal(
    shouldShowTelegramAnnouncement({ lastShownAt: base, now: base + 60_000 }),
    false,
  );
  assert.equal(
    shouldShowTelegramAnnouncement({
      lastShownAt: base,
      now: base + TELEGRAM_ANNOUNCEMENT_COOLDOWN_MS - 1,
    }),
    false,
  );
  assert.equal(
    shouldShowTelegramAnnouncement({
      lastShownAt: base,
      now: base + TELEGRAM_ANNOUNCEMENT_COOLDOWN_MS,
    }),
    true,
  );
});

test("handles clock jump backwards gracefully", () => {
  assert.equal(
    shouldShowTelegramAnnouncement({ lastShownAt: 2_000_000, now: 1_000_000 }),
    true,
  );
});
