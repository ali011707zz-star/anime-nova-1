/**
 * Explicit manga-chapter mentions in an episode title.
 *
 * This deliberately does NOT infer an adaptation mapping from pacing or
 * season ranges. It only extracts numbers the upstream episode title itself
 * names (for example, "Chapter 43 ... / Chapter 44 ..." or the Arabic
 * translation "الفصل 43 ... / الفصل 44 ..."). If the title does not name a
 * chapter, callers must hide the chapter badge.
 */

function normalizeDigits(value) {
  return String(value || "")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
}

function addChapter(set, raw) {
  const n = Number.parseInt(String(raw || ""), 10);
  if (Number.isFinite(n) && n > 0 && n <= 100000) set.add(n);
}

function addRange(set, rawStart, rawEnd) {
  const start = Number.parseInt(String(rawStart || ""), 10);
  const end = Number.parseInt(String(rawEnd || ""), 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end < start) return;
  // A title naming an implausibly wide span is not a trustworthy per-episode
  // label; keep only its endpoints rather than inventing every chapter.
  if (end - start > 30) {
    addChapter(set, start);
    addChapter(set, end);
    return;
  }
  for (let n = start; n <= end; n += 1) addChapter(set, n);
}

export function extractExplicitMangaChapters(...titles) {
  const chapters = new Set();
  const text = normalizeDigits(titles.filter(Boolean).join(" / "));

  const patterns = [
    // Chapter 43, Chapters 43-44, Ch. 43, Chapter 43.5 is intentionally not
    // rounded: the decimal guard below rejects it instead of guessing.
    /\bchapters?\s*[:#]?\s*(\d{1,6})(?:\s*(?:-|–|—|~|to)\s*(\d{1,6}))?(?!\d|\.\d)/gi,
    /\bch\.?\s*[:#]?\s*(\d{1,6})(?:\s*(?:-|–|—|~|to)\s*(\d{1,6}))?(?!\d|\.\d)/gi,
    // الفصل 43 / الفصل: 43 / الفصول 43-44 / فصل 43
    /(?:^|[^\p{L}])(?:ال)?فص(?:ل|ول)\s*[:#]?\s*(\d{1,6})(?:\s*(?:-|–|—|~|إلى|الى)\s*(\d{1,6}))?(?!\d|\.\d)/gu,
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match[2]) addRange(chapters, match[1], match[2]);
      else addChapter(chapters, match[1]);
    }
  }

  return [...chapters].sort((a, b) => a - b).slice(0, 40);
}

export function formatMangaChapterLabel(chapters) {
  const values = [...new Set((Array.isArray(chapters) ? chapters : [])
    .map((n) => Number.parseInt(String(n), 10))
    .filter((n) => Number.isFinite(n) && n > 0))]
    .sort((a, b) => a - b);
  if (!values.length) return "";

  const parts = [];
  let start = values[0];
  let previous = values[0];
  for (let i = 1; i <= values.length; i += 1) {
    const current = values[i];
    if (current === previous + 1) {
      previous = current;
      continue;
    }
    parts.push(start === previous ? String(start) : `${start}–${previous}`);
    start = current;
    previous = current;
  }

  return values.length === 1 ? `الفصل ${parts[0]}` : `الفصول ${parts.join("، ")}`;
}

/**
 * Arc-level chapter range for a cumulative episode number.
 *
 * `arcs` rows are [episodeStart, episodeEnd, chapterStart, chapterEnd] with
 * episodes cumulative across seasons (see episodeMangaArcs.json). This is an
 * arc range, NOT the exact chapters one episode adapts, so callers must
 * label it as an arc range and prefer explicit per-episode chapters above.
 */
export function arcChapterRangeForEpisode(arcs, cumulativeEpisode) {
  const ep = Number.parseInt(String(cumulativeEpisode), 10);
  if (!Array.isArray(arcs) || !Number.isFinite(ep) || ep <= 0) return null;
  for (const arc of arcs) {
    if (!Array.isArray(arc) || arc.length < 4) continue;
    const [epStart, epEnd, chStart, chEnd] = arc.map((n) => Number(n));
    if (ep >= epStart && ep <= epEnd && Number.isFinite(chStart) && Number.isFinite(chEnd) && chEnd >= chStart) {
      return [chStart, chEnd];
    }
  }
  return null;
}

export function formatMangaArcChapterLabel(range) {
  if (!Array.isArray(range) || range.length < 2) return "";
  const start = Number.parseInt(String(range[0]), 10);
  const end = Number.parseInt(String(range[1]), 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  return start === end ? `أرك الفصل ${start}` : `أرك الفصول ${start}–${end}`;
}
