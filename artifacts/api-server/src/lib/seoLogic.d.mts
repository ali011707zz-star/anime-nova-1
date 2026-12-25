export const SITE_BASE: string;
export const APP_VERSION: string;
export const OFFICIAL_TELEGRAM_URL: string;
export const FILM_VERSION: string;
export const FILM_DOWNLOADER_CODE: string;
export const FILM_OG_IMAGE: string;
export const INDEXNOW_KEY: string;
export const ROBOTS_DISALLOW_PATHS: string[];
export const SEO_DEFAULTS: {
  home: { title: string; description: string; imageAlt: string };
  app: { title: string; description: string; imageAlt: string };
  film: { title: string; description: string; imageAlt: string };
};
export const OFFICIAL_FAQ_ITEMS: Array<{ question: string; answer: string }>;
export const FILM_FAQ_ITEMS: Array<{ question: string; answer: string }>;
export interface CategorySeoPage {
  canonicalPath: string;
  canonicalUrl: string;
  title: string;
  description: string;
  heading: string;
  lead: string;
  subheading: string;
  bullets: string[];
  extraParagraph: string;
  featuredLinks: Array<{ href: string; label: string }>;
}
export const CATEGORY_SEO_PAGES: Record<string, Omit<CategorySeoPage, "canonicalUrl">>;
export function buildRobotsTxt(base?: string): string;
export function getCategorySeoPage(cleanPath: string, base?: string): CategorySeoPage | null;
export function normalizeSeoPath(rawPath: string): string;
export function needsTrailingSlashRedirect(rawPath: string): boolean;
export function buildCanonicalUrl(cleanPath: string, base?: string): string;
export function buildHreflangTags(cleanPath: string, base?: string): Array<{ hrefLang: string; href: string }>;
export function buildIndexNowPayload(base?: string): {
  host: string;
  key: string;
  keyLocation: string;
  urlList: string[];
};
export function classifySpaRoute(rawPath: string): {
  kind: "indexable" | "noindex_ok" | "not_found";
  status: number;
  robots: string;
  cleanPath: string;
};
export function buildPageJsonLd(opts: {
  base?: string;
  cleanPath?: string;
  title?: string;
  desc?: string;
  ogImage?: string;
  animeName?: string;
  animeGenres?: string[];
  animeEpisodes?: number | null;
  animeYear?: number | null;
}): Record<string, any>;
