export interface SubtitleFileCandidate {
  kind: string;
  lang: string;
  url: string;
  label: string;
}
export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}
export function buildSubtitleFileCandidates(params?: {
  subtitleUrl?: string;
  subtitleTracks?: Array<{ lang?: string; label?: string; url?: string }>;
  isArabic?: boolean;
  hardsubbed?: boolean;
  baseUrl?: string;
}): SubtitleFileCandidate[];
export function subtitleFileBaseName(title?: string, episode?: number, kind?: string): string;
export function parseSubtitleCues(body: string): SubtitleCue[];
export function cuesToSrt(cues: SubtitleCue[]): string;
