export declare const TELEGRAM_ANNOUNCEMENT_STORAGE_KEY: string;
export declare const TELEGRAM_ANNOUNCEMENT_COOLDOWN_MS: number;

export declare function shouldShowTelegramAnnouncement(params?: {
  lastShownAt?: number | string | null;
  now?: number;
  cooldownMs?: number;
}): boolean;
