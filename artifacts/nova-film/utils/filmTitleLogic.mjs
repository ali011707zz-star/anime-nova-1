const CJK_TITLE_RE =
  /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF66-\uFF9D]/;

export function hasUntranslatedCjkTitle(title) {
  const s = String(title || "").trim();
  if (!s) return false;
  if (/[\u0600-\u06FF]/.test(s)) return false;
  return CJK_TITLE_RE.test(s);
}

function isCleanDisplayTitle(title) {
  const s = String(title || "").trim();
  return Boolean(s) && !CJK_TITLE_RE.test(s) && /[\u0600-\u06FFA-Za-z]/.test(s);
}

/**
 * Display titles for a film summary: prefer Arabic, then a clean English
 * title, and never surface a CJK original as the subtitle. A work whose
 * only title is untranslated CJK keeps it (explicit search still finds
 * it); catalog lists drop it via filterDisplayableFilms.
 */
export function resolveFilmDisplayTitles(rawTitleAr, rawTitleEn) {
  const titleAr = String(rawTitleAr || "").trim();
  const titleEn = String(rawTitleEn || "").trim();
  const displayTitle = isCleanDisplayTitle(titleAr)
    ? titleAr
    : isCleanDisplayTitle(titleEn)
      ? titleEn
      : titleAr || titleEn;
  const subtitleTitle = isCleanDisplayTitle(titleEn)
    ? titleEn
    : isCleanDisplayTitle(titleAr)
      ? titleAr
      : displayTitle;
  return { titleAr: displayTitle, titleEn: subtitleTitle };
}

export function isDisplayableFilmSummary(item) {
  return Boolean(item) && !hasUntranslatedCjkTitle(item.titleAr);
}

export function filterDisplayableFilms(items) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => isDisplayableFilmSummary(item));
}
