export interface HlsVariant {
  uri: string;
  bandwidth: number;
  width: number;
  height: number;
  resolution: string;
  codecs: string;
}

export interface HlsSegment {
  uri: string;
  durationSec: number;
  sequence?: number;
  byteRange?: { offset: number; length: number };
  encryption?: { method: string; keyUri: string; iv: string };
}

export interface ParsedMediaM3u8 {
  supported: boolean;
  reason: string;
  initUri?: string | null;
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
export function parseMasterM3u8(playlistText: string, baseUrl: string): { isMaster: boolean; variants: HlsVariant[] };
export function selectBestHlsVariant(variants: HlsVariant[], preferredQuality?: string): HlsVariant | null;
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
