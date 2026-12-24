// Pure picker for TMDB Arabic titles for the AW dubbed-animation
// catalog, whose source rows carry no Arabic title at all. Strict on
// purpose: the TMDB row's original name must be the same title (token
// set, ignoring "the"), and the localized name must actually be Arabic.
// A wrong Arabic title is worse than a missing one.
import { normalizeSearchText } from "./searchAliases.mjs";

const hasArabic = (s) => /[\u0600-\u06FF]/.test(String(s || ""));

function titleTokens(value) {
  return new Set(
    normalizeSearchText(value).split(" ").filter((t) => t && t !== "the"),
  );
}

export function pickTmdbArabicTitle(results, baseTitle) {
  const base = titleTokens(baseTitle);
  if (!base.size || !Array.isArray(results)) return null;
  for (const hit of results) {
    if (!hit || (hit.media_type !== "tv" && hit.media_type !== "movie")) continue;
    const localized = String(hit.name || hit.title || "").trim();
    if (!hasArabic(localized)) continue;
    const original = String(hit.original_name || hit.original_title || "").trim();
    if (!original || hasArabic(original)) continue;
    const origTokens = titleTokens(original);
    if (origTokens.size !== base.size) continue;
    if (![...base].every((t) => origTokens.has(t))) continue;
    if (normalizeSearchText(localized) === normalizeSearchText(original)) continue;
    return localized;
  }
  return null;
}
