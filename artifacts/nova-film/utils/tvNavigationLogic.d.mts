export function computeTvRailScrollPlan(params: {
  index: number;
  prevIndex: number;
  viewableIndices: Set<number> | number[];
  minViewable: number;
  maxViewable: number;
  defaultViewPosition?: number;
}): { shouldScroll: boolean; viewPosition: number };

export function getLatestEpisodeSeriesKey(item: Record<string, any> | null | undefined): string;
export function dedupeLatestEpisodeItems<T extends Record<string, any>>(items: T[]): T[];

export function computeTvFocusRingMetrics(opts?: {
  width?: number;
  height?: number;
  isWhite?: boolean;
}): {
  borderColor: string;
  glowColor: string;
  haloColor: string;
  borderWidth: number;
  scale: number;
  elevation: number;
  shadowRadius: number;
};

export function shouldRenderJsTvFocusRing(opts?: {
  tvMode?: boolean;
  nativeRing?: boolean;
  focused?: boolean;
  nativeRingAppliedForView?: boolean;
}): boolean;

export function resolveTvFirstKeyAction(opts?: {
  hasFocusedTarget?: boolean;
  isDirectionalKey?: boolean;
  isConfirmKey?: boolean;
}): "dispatch_normal" | "recover_and_consume" | "ignore";

export function selectBestTvFocusTarget<T extends {
  focusable?: boolean;
  disabled?: boolean;
  visible?: boolean;
  inActiveModal?: boolean;
  preferred?: boolean;
  primaryAction?: boolean;
  headerAction?: boolean;
}>(candidates: T[]): T | null;

export type TvFocusCandidate = {
  id: string;
  top: number;
  bottom: number;
  centerX?: number;
  focusable?: boolean;
};
export function computeTvVerticalFocusStep(
  candidates: TvFocusCandidate[],
  currentId: string,
  direction: "down" | "up",
): string | null;
export function simulateTvVerticalFocusPath(
  candidates: TvFocusCandidate[],
  startId: string,
  direction: "down" | "up",
  maxSteps?: number,
): string[];
