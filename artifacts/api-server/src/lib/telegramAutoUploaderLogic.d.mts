import type { TgAudioLang, TgMediaSection } from "./telegramStorageLogic.mjs";

export interface BatchSessionSpec {
  section: TgMediaSection;
  title: string;
  season: number;
  nextEpisode: number;
  quality: string;
  explicitQuality: boolean;
  audioLang: TgAudioLang;
  posterUrl?: string | null;
  isManga: boolean;
}

export interface LeechJobSpec {
  section: TgMediaSection;
  title: string;
  season: number;
  quality: string;
  explicitQuality: boolean;
  audioLang: TgAudioLang;
  posterUrl: string | null;
  items: Array<{ episodeNumber: number; url: string }>;
  skippedInvalidCount: number;
}

export interface ImportRequestSpec {
  section: TgMediaSection;
  title: string;
  season: number;
  quality: string;
  explicitQuality: boolean;
  audioLang: TgAudioLang;
  fromEp: number;
  toEp: number;
  sourceUrl: string | null;
  posterUrl: string | null;
}

export function isSafePublicMediaUrl(rawUrl: string): boolean;
export function parseBatchCommand(rawText: string): { ok: true; session: BatchSessionSpec } | { ok: false; errorAr: string };
export function parseLeechCommand(rawText: string): { ok: true; job: LeechJobSpec } | { ok: false; errorAr: string };
export function parseImportCommand(rawText: string): { ok: true; request: ImportRequestSpec } | { ok: false; errorAr: string };
export function detectImplicitAutoCommand(rawText: string): "import" | "leech" | null;
export function classifyPhotoCaptionAction(rawCaption: string): { kind: "command" | "url" | "poster" | "works" | "none"; command: "import" | "leech" | "batch" | "poster" | "other" | null; shouldOcr: boolean };
export function isUsableImportCandidateUrl(rawUrl: string): boolean;
export function selectImportCandidates(candidates: Array<{ url: string; episodeNumber: number | null }>, sourceUrl: string | null, fromEp: number, toEp: number): Array<{ episodeNumber: number; url: string }>;
export function extractCandidateEpisodeLinksFromHtml(html: string, baseUrl: string): Array<{ url: string; episodeNumber: number | null; kind: "direct" | "host" | "episode_page" }>;
export function extractDirectMediaFromEpisodeHtml(html: string, baseUrl: string): { url: string; kind: "mp4" | "hls" | "host" | "iframe" } | null;
export function extractDirectMediaCandidatesFromEpisodeHtml(html: string, baseUrl: string, max?: number): Array<{ url: string; kind: "mp4" | "hls" | "host" | "iframe" }>;
export function validateEpisodeMediaProbe(probe: { size?: number; duration?: number; width?: number; height?: number; hasVideo?: boolean; videoCodec?: string; fps?: number }, section?: string): { ok: boolean; error: string | null };
export function classifyPullErrorArabic(rawError: unknown): string;
export function formatReplacementAlertMessage(item: any, reasonAr: string, remainingCount?: number): string;
export function buildReplacementInlineKeyboard(itemId: number): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
export function formatAutomationHelpMessage(): string;
