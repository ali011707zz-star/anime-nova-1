export const TELEGRAM_ANNOUNCEMENT_STORAGE_KEY =
  "nova-telegram-announcement-last-shown-v1";

export const TELEGRAM_ANNOUNCEMENT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Show the Telegram channel announcement modal at most once per 24 hours.
 * Fail-open on missing, corrupted, or future-skewed timestamps so clock
 * changes never permanently lock out the prompt.
 */
export function shouldShowTelegramAnnouncement({
  lastShownAt = null,
  now = Date.now(),
  cooldownMs = TELEGRAM_ANNOUNCEMENT_COOLDOWN_MS,
} = {}) {
  if (lastShownAt == null || lastShownAt === "") return true;
  const parsed = Number(lastShownAt);
  if (!Number.isFinite(parsed) || parsed <= 0) return true;
  const elapsed = now - parsed;
  if (elapsed < 0) return true;
  return elapsed >= cooldownMs;
}
