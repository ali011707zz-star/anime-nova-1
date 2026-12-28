export type SkipInterval = { start: number; end: number };

export type ResolvedSkipTimes = {
  intro: SkipInterval | null;
  outro: SkipInterval | null;
};

export function validateSkipInterval(
  value: unknown,
  duration?: number,
): SkipInterval | undefined;

export function resolveSkipTimes(input: {
  sourceIntroProp?: unknown;
  sourceIntro?: unknown;
  sourceOutroProp?: unknown;
  sourceOutro?: unknown;
  fetchedIntro?: unknown;
  fetchedOutro?: unknown;
  duration?: number;
}): ResolvedSkipTimes;

export function parseAniSkipTimes(payload: unknown): ResolvedSkipTimes;

export function buildSkipScopeKey(input: {
  anilistId?: number;
  episode?: number;
  title?: string;
  sourceSite?: string;
  sourceUrl?: string;
  intro?: SkipInterval;
  outro?: SkipInterval;
}): string;

export function isSkipInRange(
  interval: unknown,
  position: number,
  duration?: number,
  dismissed?: boolean,
  lead?: number,
): boolean;

export function decideSkipConfirmation(input?: {
  rawPosition?: number;
  end?: number;
  duration?: number;
  attempt?: number;
  maxAttempts?: number;
  isSeeking?: boolean;
  startPosition?: number;
}): "confirmed" | "wait" | "retry" | "restore";

export function isDuplicateSkipPress(
  last: { key: string; segment: string; end: number; at: number } | null | undefined,
  next: { key: string; segment: string; end: number; at: number } | null | undefined,
  windowMs?: number,
): boolean;

export function shouldRemoteOkSkip(input?: {
  showControls?: boolean;
  inSkipRange?: boolean;
  isSelect?: boolean;
  skipFocused?: boolean;
  otherControlFocused?: boolean;
  progressFocused?: boolean;
  userNavigated?: boolean;
  menuOpen?: boolean;
}): boolean;

export function computeEffectiveSkipTarget(interval: { start: number; end: number } | undefined, duration: number): number;

export function isSkipKeyframeLanded(params?: {
  rawPosition?: number;
  startPosition?: number;
  end?: number;
  duration?: number;
}): boolean;
