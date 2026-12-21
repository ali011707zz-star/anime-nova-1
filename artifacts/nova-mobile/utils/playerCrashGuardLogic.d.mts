export const MAX_SUBTITLE_CUES: number;
export const MAX_SUBTITLE_CUE_TEXT_CHARS: number;
export const TABLET_FORWARD_BUFFER_SECONDS: number;
export const DEFAULT_FORWARD_BUFFER_SECONDS: number;

export interface SubtitleCueLike {
  start: number;
  end: number;
  text: string;
}

export declare function isOpenSubtitlesDirectUrl(
  url: string | null | undefined,
): boolean;
export declare function unwrapSubtitleProxyUrl(rawUrl: string): string;
export declare function resolveSubtitleFetchUrl(input: {
  rawUrl: string;
  isArabic?: boolean;
  subLang?: string;
  baseUrl?: string;
}): {
  url: string;
  innerUrl: string;
  isDirectArabic: boolean;
  alreadyTranslated: boolean;
};
export declare function shouldFetchSubtitleTracks(input: {
  subtitleUrl?: string | null;
  wantsSmartSub?: boolean;
  subtitlesDisabled?: boolean;
  hasPropCues?: boolean;
  anilistId?: number | null;
  episode?: number | null;
}): boolean;
export declare function capSubtitleCues<T extends SubtitleCueLike>(
  cues: T[] | null | undefined,
  maxCues?: number,
): T[];
export declare function resolveForwardBufferSeconds(input: {
  isTablet?: boolean;
  tvMode?: boolean;
}): number;
export declare const MAX_BUFFER_BYTES_PHONE: number;
export declare const MAX_BUFFER_BYTES_TABLET: number;
export declare const MAX_BUFFER_BYTES_TV: number;
export declare function resolveMaxBufferBytes(input?: {
  isTablet?: boolean;
  tvMode?: boolean;
}): number;
export declare const MAX_AUTO_SOURCE_SWITCHES: number;
export declare const AUTO_SOURCE_SWITCH_WINDOW_MS: number;
export declare function shouldAllowAutoSourceSwitch(input?: {
  switchTimestamps?: number[];
  nowMs?: number;
  maxSwitches?: number;
  windowMs?: number;
}): boolean;
export declare function shouldReplaceNativeSource(input: {
  nativeIndex: number;
  sourceIndex: number;
  nativeNonce: number;
  sourceNonce: number;
  nativeUrl?: string | null;
  sourceUrl?: string | null;
}): boolean;
export declare function shouldLogPlayerErrorOnce(
  seenKeys: Set<string>,
  key: string,
): boolean;
export declare function resolvePlayerSurfaceType(input: {
  platformOS?: string;
  isTablet?: boolean;
  tvMode?: boolean;
}): "surfaceView" | "textureView" | undefined;
export declare function shouldDeferPlayerSurfaceMount(input: {
  platformOS?: string;
  tvMode?: boolean;
  winWidth?: number;
  winHeight?: number;
  settled?: boolean;
}): boolean;
export declare function shouldApplyBufferOptionsBeforeReplace(input: {
  platformOS?: string;
  hasLoadedOnce?: boolean;
}): boolean;

export type TabletBlackScreenAction = "none" | "remount-surface" | "open-isolated" | "switch-source";
export declare function resolveTabletBlackScreenAction(input: {
  platformOS?: string;
  engine?: string;
  isTablet?: boolean;
  tvMode?: boolean;
  playing?: boolean;
  position?: number;
  duration?: number;
  sustainedChecks?: number;
  attempts?: number;
  isolatedAvailable?: boolean;
  intentToPlay?: boolean;
  postRemountStalledMs?: number;
  positionAdvancedSinceRemount?: boolean;
}): TabletBlackScreenAction;
export declare function shouldPreferIsolatedTabletPlayer(input: {
  platformOS?: string;
  isTablet?: boolean;
  tvMode?: boolean;
  hasLocalSource?: boolean;
  isolatedAvailable?: boolean;
  winWidth?: number;
  winHeight?: number;
}): boolean;
export declare function isGalaxyNote10Model(model?: string | null): boolean;
export declare function isBlackScreenSurfaceDevice(input: {
  platformOS?: string;
  isTablet?: boolean;
  tvMode?: boolean;
  hasLocalSource?: boolean;
  winWidth?: number;
  winHeight?: number;
  model?: string;
}): boolean;
export type BlackScreenSurfaceRoute = "in-process" | "in-process-surface" | "isolated";
export declare function resolveBlackScreenSurfaceRoute(input: {
  affected?: boolean;
  surfaceViewSupported?: boolean;
  isolatedAvailable?: boolean;
}): BlackScreenSurfaceRoute;
export declare function shouldPreferIsolatedNote10Player(input: {
  platformOS?: string;
  tvMode?: boolean;
  hasLocalSource?: boolean;
  isolatedAvailable?: boolean;
  model?: string;
}): boolean;
export const PLAYER_LAUNCH_CRASH_TTL_MS: number;
export const PLAYER_ISOLATED_FALLBACK_TTL_MS: number;
export type PlayerEngine = "nova-media3" | "expo-video";
export interface LaunchGuardRecord {
  status?: "launching" | "ready" | "clean" | "backgrounded" | "error";
  startedAt?: number;
  crashCount?: number;
  isolatedFallback?: boolean;
  isolatedAt?: number;
}
export declare function hasLocalPlaybackSource(
  sources: Array<{ url?: string | null }> | null | undefined,
): boolean;
export declare function resolvePlayerEngine(input: {
  platformOS?: string;
  hasLocalSource?: boolean;
  novaMedia3Available?: boolean;
  forceExpoVideo?: boolean;
}): PlayerEngine;
export declare function isNovaMedia3HlsUrl(url: string | null | undefined): boolean;
export declare function toNovaMedia3Url(
  url: string | null | undefined,
  isHls?: boolean,
): string;
export declare function evaluateLaunchGuardOnEnter(
  record: LaunchGuardRecord | null | undefined,
  options?: { nowMs?: number; crashTtlMs?: number; isolatedTtlMs?: number },
): {
  crashCount: number;
  shouldUseIsolated: boolean;
  detectedCrash: boolean;
};
