// Pure matching logic for ArabSeed drama posts (Nova Film only).
// ArabSeed post titles look like:
//   "مسلسل Squid Game الموسم الاول الحلقة 1 الاولى مترجمة"
//   "مسلسل الطائر الرفراف الموسم الثالث الحلقة 21 الحادية والعشرون مترجمة"
//   "مسلسل الكبير اوي 8 الحلقة 21 الحادية والعشرون"   (bare number = season)
//   "مسلسل باب الحارة 13 الحلقة 31 ..."               (bare number = season)
// Strict season/episode + title-word matching: a wrong-episode server is
// worse than zero servers, so anything ambiguous is rejected.

const ORDINALS = {
  "الاول": 1, "الأول": 1, "الاولى": 1, "الأولى": 1, "الاولي": 1,
  "الثاني": 2, "الثانية": 2, "الثالث": 3, "الثالثة": 3,
  "الرابع": 4, "الرابعة": 4, "الخامس": 5, "الخامسة": 5,
  "السادس": 6, "السادسة": 6, "السابع": 7, "السابعة": 7,
  "الثامن": 8, "الثامنة": 8, "التاسع": 9, "التاسعة": 9,
  "العاشر": 10, "العاشرة": 10, "الحادي": 11, "الثاني عشر": 12,
};

const STOPWORDS = new Set([
  "مسلسل", "فيلم", "برنامج", "مترجمه", "مترجم", "مدبلجه", "مدبلج",
  "حلقه", "موسم", "اخيره", "والاخيره",
  "the", "a", "an", "season", "episode", "ep", "s", "e",
  "1080p", "720p", "480p", "hd", "fhd", "web", "dl",
  "ثاني", "ثالث", "رابع", "خامس", "سادس", "سابع", "ثامن", "تاسع", "عاشر",
  "عشر", "عشره", "والعشرون", "عشرون", "والثلاثون", "ثلاثون",
  "حاديه", "ثانيه", "ثالثه", "رابعه", "خامسه", "سادسه",
  "سابعه", "ثامنه", "تاسعه", "عاشره", "اولى", "اولي", "اول",
]);

export function decodeArabSeedTitle(raw) {
  return String(raw || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
}

export function normalizeTitleWords(raw) {
  const s = decodeArabSeedTitle(raw)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();
  return s.split(/\s+/)
    .map((w) => (w.length >= 4 && w.startsWith("ال") ? w.slice(2) : w))
    .filter((w) => w && !STOPWORDS.has(w) && !STOPWORDS.has("ال" + w));
}

export function parseArabSeedSeasonEp(rawTitle) {
  const title = decodeArabSeedTitle(rawTitle);
  const epM = title.match(/الحلقة\s+(\d+)/);
  const ep = epM ? Number.parseInt(epM[1], 10) : null;
  let season = null;
  const seasonM = title.match(/الموسم\s+(\d+|الاول|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر)/);
  if (seasonM) {
    season = /^\d+$/.test(seasonM[1]) ? Number.parseInt(seasonM[1], 10) : (ORDINALS[seasonM[1]] ?? null);
  } else if (epM) {
    // Bare season number right before "الحلقة": "الكبير اوي 8 الحلقة 21"
    const before = title.slice(0, epM.index).trim();
    const bareM = before.match(/(?:^|\s)(\d{1,2})$/);
    if (bareM) {
      const n = Number.parseInt(bareM[1], 10);
      if (n >= 2 && n <= 40) season = n;
    }
  }
  return { season, ep };
}

/**
 * True when an ArabSeed post title is the requested work/season/episode.
 * queries: title variants (real English, Arabic, original) in priority order.
 */
export function matchArabSeedPost(rawTitle, queries, season, ep, type) {
  const title = decodeArabSeedTitle(rawTitle);
  if (!title) return false;
  const parsed = parseArabSeedSeasonEp(title);
  if (type === "tv") {
    if (parsed.ep === null || parsed.ep !== ep) return false;
    if (parsed.season !== null && parsed.season !== season) return false;
    if (parsed.season === null && season > 1) return false;
  } else if (parsed.ep !== null) {
    return false;
  }
  const postWords = normalizeTitleWords(title).filter((w) => !/^\d+$/.test(w));
  if (postWords.length === 0) return false;
  const postSet = new Set(postWords);
  for (const q of queries || []) {
    const qWords = normalizeTitleWords(q).filter((w) => !/^\d+$/.test(w));
    if (qWords.length === 0) continue;
    const hits = qWords.filter((w) => postSet.has(w)).length;
    const ratio = hits / qWords.length;
    const extraWords = postWords.filter((w) => !qWords.includes(w));
    const isLatin = /[a-z]/.test(qWords.join(" "));
    // Latin: no extra Latin title words ("Squid Game The Challenge" !=
    // "Squid Game"), but an Arabic subtitle/descriptor after the English
    // title is fine ("The Voice Kids احلى صوت" == "The Voice Kids").
    // Arabic: allow one extra word (spelling/article variants).
    const extra = isLatin
      ? extraWords.filter((w) => /[a-z]/.test(w)).length
      : extraWords.length;
    const extraOtherScript = isLatin
      ? extraWords.filter((w) => !/[a-z]/.test(w)).length
      : 0;
    if (ratio >= 0.75 && hits >= Math.min(2, qWords.length)
      && extra <= (isLatin ? 0 : 1) && extraOtherScript <= 2) {
      return true;
    }
  }
  return false;
}
