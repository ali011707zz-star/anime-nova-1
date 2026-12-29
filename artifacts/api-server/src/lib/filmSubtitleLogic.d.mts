export interface StremioSubRow {
  url?: string;
  lang?: string;
  subtitleFileName?: string;
  movieReleaseName?: string;
  releaseGroup?: string;
  releaseOther?: string;
  fpsMilli?: number;
}
export function classifySubtitleRelease(item: StremioSubRow): {
  score: number;
  tier: "web" | "std" | "cam";
  isCam: boolean;
  isDigital: boolean;
};
export function rankStremioSubtitles(rows: StremioSubRow[]): Array<{
  row: StremioSubRow;
  index: number;
  score: number;
  tier: "web" | "std" | "cam";
  isCam: boolean;
  isDigital: boolean;
}>;
export function cleanSubtitleTextToVtt(text: string): string;
export function filmArabicTrackPriority(track: { id?: string }): number;
