export const SITE_BASE: string;
export const APP_VERSION: string;
export const OFFICIAL_TELEGRAM_URL: string;
export const INDEXNOW_KEY: string;
export const SEO_DEFAULTS: {
  home: { title: string; description: string; imageAlt: string };
  app: { title: string; description: string; imageAlt: string };
};
export const OFFICIAL_FAQ_ITEMS: Array<{ question: string; answer: string }>;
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
}): Record<string, any>;
