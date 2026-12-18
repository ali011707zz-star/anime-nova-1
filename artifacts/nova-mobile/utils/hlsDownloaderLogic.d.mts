export interface HlsVariant {
  uri: string;
  bandwidth: number;
  width: number;
  height: number;
  resolution: string;
  codecs: string;
  audioGroup?: string;
}

export interface HlsByteRange { offset: number; length: number }
export interface HlsSegmentKey { method: string; uri: string; ivHex: string | null }

export interface HlsSegment {
  uri: string;
  durationSec: number;
  byteRange?: HlsByteRange | null;
  key?: HlsSegmentKey | null;
  sequence?: number;
}

export interface ParsedMediaM3u8 {
  supported: boolean;
  reason: string;
  initUri?: string | null;
  initByteRange?: HlsByteRange | null;
  segments: HlsSegment[];
  isVod: boolean;
  totalDurationSec: number;
}

export type HlsCandidateMode = "direct" | "direct-unwrapped" | "vps-direct-segs" | "vps-hls-proxy";

export interface HlsManifestCandidate {
  url: string;
  headers?: Record<string, string>;
  mode: HlsCandidateMode;
}

export function resolvePlaylistEntryUrl(value: string, baseUrl: string): string;
export function parseM3u8AttrList(attrString: string): Record<string, string>;
export interface HlsAudioRendition { uri: string; groupId: string; language: string; name: string; isDefault: boolean; autoselect: boolean }
export function parseMasterM3u8(playlistText: string, baseUrl: string): { isMaster: boolean; variants: HlsVariant[]; audioRenditions: HlsAudioRendition[] };
export function hlsMasterNeedsAudioMux(master: { isMaster: boolean; variants: HlsVariant[]; audioRenditions?: HlsAudioRendition[] }, preferredQuality?: string): boolean;
export function selectBestHlsVariant(variants: HlsVariant[], preferredQuality?: string): HlsVariant | null;
export function rankHlsVariants(variants: HlsVariant[], preferredQuality?: string): HlsVariant[];
export function parseMediaM3u8(playlistText: string, baseUrl: string): ParsedMediaM3u8;
export function canPhoneFetchHlsDirectly(url: string): boolean;
export function decodeBase64Utf8(encoded: string): string;
export function buildRefererHeaders(referer: string, existingHeaders?: Record<string, string>): Record<string, string>;
export function computeHlsSegmentConcurrency(mode: HlsCandidateMode, directSegsHeaderConfirmed?: boolean): number;
export function buildHlsManifestCandidates(input: {
  manifestUrl?: string;
  fallbackUrl?: string;
  headers?: Record<string, string>;
  baseUrl?: string;
}): HlsManifestCandidate[];
export function hexToBytes(hex: string): Uint8Array;
export function hlsSegmentIv(key: HlsSegmentKey | null | undefined, sequence?: number): Uint8Array;
export function decryptAes128Cbc(data: Uint8Array, keyBytes: Uint8Array, ivBytes: Uint8Array): Uint8Array | null;
