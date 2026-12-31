export type SupportAdStatus =
  | "rewarded"
  | "closed_early"
  | "no_fill"
  | "timeout"
  | "init_failed"
  | "unsupported";

export declare const SUPPORT_AD_COUNT_STORAGE_KEY: string;
export declare const SUPPORT_AD_COOLDOWN_MS: number;
export declare function parseSupportAdCount(raw: unknown): number;
export declare function canTriggerSupportAd(params?: {
  inFlight?: boolean;
  lastCompletedAt?: number;
  now?: number;
  cooldownMs?: number;
}): { ok: boolean; waitSec: number };
export declare function formatSupportAdResultMessage(status: SupportAdStatus): string;
