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
