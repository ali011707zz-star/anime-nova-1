import type { TgMediaSection } from "./telegramStorageLogic.mjs";

export interface AiSearchIntents {
  urls: string[];
  sectionHint: TgMediaSection | null;
  rangeHint: { fromEp: number; toEp: number } | null;
  wantsStartAction: boolean;
  wantsExternalSources?: boolean;
  wantsSearch?: boolean;
  wantsRetry?: boolean;
  seasonHint?: number | null;
  episodeHint?: number | null;
  qualityHint?: string | null;
  queries: string[];
}

export interface AiGroundedSearchHit {
  title: string;
  titleEn?: string | null;
  section: TgMediaSection;
  sourceLabel: string;
  canAutoImport: boolean;
  episodesCount?: number | null;
  year?: number | null;
  posterUrl?: string | null;
  sourceUrl?: string | null;
  existingSeriesId?: number | null;
  suggestedCommand?: string | null;
}

export interface AiInspectedPage {
  url: string;
  finalUrl?: string;
  title?: string;
  posterUrl?: string | null;
  episodeLinks?: Array<{ url: string; episodeNumber: number | null }>;
  mediaUrls?: string[];
  iframes?: string[];
}

export interface AiCommandProposal {
  kind: "import" | "leech" | "batch" | "poster";
  section: TgMediaSection;
  title: string;
  posterUrl: string | null;
  sourceUrl: string | null;
  commandText: string;
  buttonLabel: string;
}

export function getSectionHashtag(section: TgMediaSection): string;
export function extractAiSearchIntents(rawPrompt: string): AiSearchIntents;
export function buildReadyBotCommand(opts: {
  kind?: "import" | "leech" | "batch" | "poster";
  section: TgMediaSection;
  title: string;
  posterUrl?: string | null;
  sourceUrl?: string | null;
  episodeUrls?: string[];
  fromEp?: number;
  toEp?: number;
  season?: number;
  quality?: string;
}): string | null;
export function buildNovaBotAiContext(opts: {
  queueSummary?: string;
  missingPosters?: Array<{ id: number; title: string; section: TgMediaSection }>;
  searchResults?: AiGroundedSearchHit[];
  inspectedPages?: AiInspectedPage[];
  intents?: AiSearchIntents | null;
}): string;
export function formatAiReplyAsTelegramHtml(rawText: string): string;
export function parseDirectPosterCommand(rawText: string): {
  section: TgMediaSection | null;
  title: string;
  posterUrl: string;
} | null;
export function extractAiCommandProposals(opts: {
  aiReply?: string;
  searchResults?: AiGroundedSearchHit[];
  inspectedPages?: AiInspectedPage[];
  rangeHint?: { fromEp: number; toEp: number } | null;
}): AiCommandProposal[];

export function sanitizeAiReplyUrls(opts: {
  aiReply?: string;
  searchResults?: AiGroundedSearchHit[];
  inspectedPages?: AiInspectedPage[];
  proposals?: AiCommandProposal[];
}): string;

export interface RequestedWork {
  titleAr: string | null;
  titleEn: string | null;
  title: string;
  section: TgMediaSection | null;
}
export function parseRequestedWorks(rawText: string): RequestedWork[];
export function classifyBotImageText(rawText: string, caption?: string): {
  kind: "screenshot_requests" | "screenshot" | "poster" | "poster_or_other";
  works: RequestedWork[];
  uiMarkers: number;
};
