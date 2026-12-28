export const CASTLE_HOSTS: string[];
export const CASTLE_CHANNEL: string;
export const CASTLE_CLIENT_TYPE: string;
export const CASTLE_LANG: string;
export const CASTLE_PACKAGE: string;
export const CASTLE_APK_SIGN_KEY: string;
export const ISO_TO_CASTLE_LANGS: Record<string, string[]>;

export function deriveCastleAesKey(base64Key: string): Buffer;
export function decryptCastlePayload(rawText: string, aesKey: Buffer): any;
export function normalizeCastleTitle(s: string): string;
export function isCastleTvType(movieType: number | string | undefined): boolean;
export function pickBestCastleCandidate(
  rows: any[],
  queryTitle: string,
  wantType: "movie" | "tv",
  wantYear?: number,
): { movieId: string; title: string; isTv: boolean; score: number } | null;
export function pickOriginalCastleAudioTrack(
  tracks: any[],
  origLangIso?: string,
): { languageId: string; languageName: string; low: string } | null;
export function isSignedCastleUrl(url: string): boolean;
export function isCastlePreviewStream(streamData: any): boolean;
