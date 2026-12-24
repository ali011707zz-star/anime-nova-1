export const EXTERNAL_MAPPING_SUCCESS_TTL_MS: number;
export const EXTERNAL_MAPPING_FAILURE_TTL_MS: number;

export function externalMappingCacheTtlMs(success: boolean): number;

export function parseKitsuMappings(payload: any): { anilistId: number; malId: number };

export function normalizeExternalFormat(value: unknown): string;

export function isCompatibleExternalCandidate(external: any, candidate: any): boolean;

export function selectCanonicalByTitle(external: any, candidates: any[]): any | null;

export function verifyMappedCandidate(
  candidate: any,
  expected: { anilistId?: number; malId?: number },
): boolean;

export function buildCanonicalMedia(
  candidate: any,
  externalSource: string,
  externalId: number,
): any | null;
