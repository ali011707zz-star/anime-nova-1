export interface SubtitleCueLike {
  start: number;
  end: number;
  text: string;
}

export type TvBackAction =
  | "close_sub_panel"
  | "close_fit_menu"
  | "close_speed_menu"
  | "hide_controls"
  | "exit_player";

export declare function findActiveSubtitleCue<T extends SubtitleCueLike>(
  sortedCues: T[],
  ct: number,
): T | null;

export declare function resolveStableSubtitleTime(
  rawCt: unknown,
  lastValidCt: number,
  isPlaying: boolean,
): number | null;

export declare function resolveDoubleTapSide(
  explicitSide: "L" | "R" | undefined,
  pageX: number,
  containerWidth: number,
  containerLeft?: number,
): "L" | "R";

export interface PlayerTapRecord {
  time: number;
  side: "L" | "R";
}

export interface PlayerDoubleTapRecord {
  time: number;
  side: "L" | "R";
  count: number;
}

export declare function evaluatePlayerTap(params: {
  now: number;
  side: "L" | "R";
  lastTap: PlayerTapRecord | null;
  lastDoubleTap: PlayerDoubleTapRecord | null;
  doubleTapWindowMs?: number;
  chainWindowMs?: number;
}): {
  action: "double_tap" | "schedule_single_tap";
  side: "L" | "R";
  chainCount: number;
  nextLastTap: PlayerTapRecord | null;
  nextLastDoubleTap: PlayerDoubleTapRecord | null;
};

export declare function resolveTvBackAction(state: {
  showSubPanel?: boolean;
  showFitMenu?: boolean;
  showSpeedMenu?: boolean;
  showControls?: boolean;
  tvMode?: boolean;
  isLocked?: boolean;
  error?: boolean;
  isEnded?: boolean;
}): TvBackAction;

export type TvRootBackExitAction = "navigate_back" | "show_exit_hint" | "exit_app";

export declare function isTvProgressBarFocused(state: {
  progressFocused?: boolean;
  progressTag?: number | null;
  lastNativeFocusTag?: number | null;
  otherControlTags?: Array<number | undefined | null>;
  allowProgressPreferred?: boolean;
  lastFocusedOtherAt?: number;
  controlsShownAt?: number;
}): boolean;

export declare function resolveTvRingSeekDirection(
  prevSlot: number | null | undefined,
  nextSlot: number | null | undefined,
  ringSize?: number,
): 1 | -1 | 0;

export declare function resolveTvRootBackExit(state: {
  isAppRoot: boolean;
  now: number;
  lastBackAt: number;
  windowMs?: number;
}): TvRootBackExitAction;

export function computeTvSeekStep(params: {
  baseStep?: number;
  streakSteps?: number;
}): number;

export function shouldAcceptTvSeekEvent(params: {
  now: number;
  lastEventAt?: number;
  lastEventSource?: string;
  source?: string;
  direction: 1 | -1 | 0;
  lastDirection?: 1 | -1 | 0;
  repeatCount?: number;
  minRepeatIntervalMs?: number;
  crossSourceDedupMs?: number;
}): boolean;

export function isRemoteVolumeKeyCode(keyCode: number): boolean;

export function shouldSyncVolumeChangeInPlayer(params?: {
  tvMode?: boolean;
}): boolean;

export function getTvSeekCommitDelayMs(params: {
  hasKeyUpEvent?: boolean;
  isKeyHeld?: boolean;
  isRapid?: boolean;
}): number;
