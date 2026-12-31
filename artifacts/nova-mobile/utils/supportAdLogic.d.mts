export const SUPPORT_AD_COUNT_STORAGE_KEY: string;
export const SUPPORT_AD_COOLDOWN_MS: number;

export type SupportAdStatus =
  | "rewarded"
  | "closed_early"
  | "no_fill"
  | "timeout"
  | "init_failed"
  | "unsupported";

export function parseSupportAdCount(raw: string | number | null | undefined): number;

export function canTriggerSupportAd(params?: {
  inFlight?: boolean;
  lastCompletedAt?: number;
  now?: number;
  cooldownMs?: number;
}): { ok: boolean; waitSec: number };

export function extractLevelPlayError(error: unknown): { code: string; message: string };

export function formatSupportAdDiagnostic(stage: string, error?: unknown): string;

export function formatSupportAdResultMessage(status: SupportAdStatus): string;
