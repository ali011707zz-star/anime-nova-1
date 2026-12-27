export type WebThemeId = "dark" | "vivid" | "amoled" | "light";
export type WebPosterSize = "normal" | "large";

export interface WebThemeSpec {
  id: WebThemeId;
  label: string;
  desc: string;
  swatch: string;
  accentSwatch: string;
  isLight: boolean;
  vars: Record<string, string>;
}

export interface AppOnlyClassification {
  isAppOnly: boolean;
  category: "manga" | "spacetoon" | "animation" | "cartoon" | "web";
  badge: string;
  title: string;
  subtitle: string;
}

export const WEB_THEME_STORAGE_KEY: string;
export const WEB_POSTER_SIZE_KEY: string;
export const WEB_PREFS_EVENT: string;
export const WEB_THEMES: Record<WebThemeId, WebThemeSpec>;

export function normalizeWebTheme(raw: unknown): WebThemeId;
export function normalizePosterSize(raw: unknown): WebPosterSize;
export function getPosterGridClasses(posterSize: WebPosterSize | string): string;
export function classifyAppOnlyPath(pathname: string): AppOnlyClassification;
export function getSavedWebTheme(): WebThemeId;
export function getSavedPosterSize(): WebPosterSize;
export function applyWebTheme(rawTheme: string): WebThemeId;
export function setSavedPosterSize(rawSize: string): WebPosterSize;
