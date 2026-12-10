export function hasUntranslatedCjkTitle(title: string): boolean;
export function resolveFilmDisplayTitles(
  rawTitleAr: string,
  rawTitleEn: string,
): { titleAr: string; titleEn: string };
export function isDisplayableFilmSummary(item: { titleAr?: string } | null | undefined): boolean;
export function filterDisplayableFilms<T>(items: T[]): T[];
