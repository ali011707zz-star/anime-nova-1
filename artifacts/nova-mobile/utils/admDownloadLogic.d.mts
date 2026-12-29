export type DownloadMethodPref = "ask" | "internal" | "adm" | "1dm";

export const DOWNLOAD_METHOD_STORAGE_KEY: string;
export const ADM_PLAY_STORE_URL: string;
export const ADM_MARKET_URL: string;
export const ADM_PACKAGES: string[];

export function normalizeDownloadMethodPref(value: unknown): DownloadMethodPref;

export function isAdmAvailableOnDevice(params: {
  platformOs: string;
  tvMode: boolean;
}): boolean;

export function isSiteStaticallyEligibleForAdm(
  site?: string | null,
  provider?: string | null,
): boolean;

export interface AdmResolutionInput {
  url?: string | null;
  rawUrl?: string | null;
  directUrl?: string | null;
  directType?: string | null;
  mediaType?: string | null;
  site?: string | null;
  provider?: string | null;
  isEmbed?: boolean;
  headers?: Record<string, string> | null;
  apiBase?: string;
}

export interface AdmResolutionResult {
  eligible: boolean;
  directUrl: string | null;
  needsMfResolve: boolean;
  mfLink: string | null;
  reason: string;
  messageAr: string;
}

export function resolveAdmDirectMp4(input: AdmResolutionInput): AdmResolutionResult;

export function buildAdmFileName(params: {
  title?: string | null;
  ep?: number | string | null;
  quality?: string | null;
}): string;

export function buildAdmIntentUrls(directUrl: string, fileName?: string): string[];

export const ADM_PROBE_CHROME_UA: string;
export const ADM_PROBE_ALT_UA: string;
export function buildAdmProbeHeaderVariants(
  baseHeaders?: Record<string, string> | null,
): Record<string, string>[];
export function isRetriableAdmProbeFailure(params?: {
  status?: number;
  reason?: string;
}): boolean;
export function scoreAdmCandidateHost(candidate?: {
  url?: string | null;
  rawUrl?: string | null;
  directUrl?: string | null;
  directType?: string | null;
}): number;

export function buildAdmHeaderlessProbeVariants(): Record<string, string>[];
export function shouldUseFinalRedirectUrl(
  originalUrl: string,
  finalUrl?: string | null,
  apiBase?: string,
): string;
export function pickCrossServerAdmCandidates<T extends {
  site?: string;
  url?: string;
  rawUrl?: string;
  directUrl?: string;
  directType?: string;
  quality?: string;
  isEmbed?: boolean;
}>(
  allSources: T[],
  options?: { excludeSite?: string; wantedQuality?: string },
): T[];

export function isSiteAdmSupported(site?: string | null): boolean;

export interface AdmServerAssistedInput extends AdmResolutionInput {
  downloadToken?: string | null;
  title?: string | null;
  ep?: number | string | null;
  quality?: string | null;
}

export interface AdmServerAssistedResult {
  ok: boolean;
  admUrl: string | null;
  prepareUrl: string | null;
  needsPrepare: boolean;
  mode: "tg-direct" | "vps-mp4-relay" | "vps-hls-remux" | "none";
  reason: string;
  messageAr: string;
}

export function buildAdmServerAssistedUrl(
  input: AdmServerAssistedInput,
): AdmServerAssistedResult;

export const ONEDM_PLAY_STORE_URL: string;
export const ONEDM_MARKET_URL: string;
export const ONEDM_PACKAGES: string[];

export function isDirectExternalHlsEligibleForOneDm(params: {
  url?: string | null;
  headers?: Record<string, string> | null;
  apiBase?: string;
}): boolean;

export function buildOneDmIntentUrls(targetUrl: string, fileName?: string): string[];

export interface OneDmUrlResult {
  ok: boolean;
  targetUrl: string | null;
  kind: "mp4" | "hls" | "none";
  mode: string;
  needsProbe: boolean;
  fileName: string;
  reason: string;
  messageAr: string;
}

export function buildOneDmUrl(input: AdmServerAssistedInput): OneDmUrlResult;
