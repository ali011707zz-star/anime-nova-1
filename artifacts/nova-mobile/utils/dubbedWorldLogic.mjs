/**
 * Pure, dependency-free logic for the ANIME NOVA Dubbed World ("عالم المدبلج"):
 * - Route-param normalization to 4 contextual bottom tabs + cartoon sub-sources
 * - Dubbed-only Continue Watching filtering, deduplication, and progress calculation
 * - Curated Hero Banner slide interleaving across dubbed providers
 * - Deterministic Android/TV Back action resolution
 */

export const DUBBED_WORLD_TABS = ["home", "anime", "cartoon", "spacetoon"];

export const CARTOON_SUB_TABS = [
  "cartoon2",
  "animation",
  "riyo_animation",
  "cartoon",
  "cartoon3",
];

const DUBBED_HISTORY_KINDS = new Set(["dubbed", "aw-dubbed", "stardima"]);

/**
 * Maps an optional `?tab=` query param into `{ worldTab, cartoonSubTab }`.
 * Default (no param or "home") opens the full Dubbed World Home hub.
 */
export function resolveDubbedWorldTarget(routeTab) {
  const raw = String(Array.isArray(routeTab) ? routeTab[0] : routeTab || "")
    .trim()
    .toLowerCase();

  if (!raw || raw === "home" || raw === "hub") {
    return { worldTab: "home", cartoonSubTab: "cartoon2" };
  }
  if (raw === "anime" || raw === "dubbed-anime" || raw === "animezid") {
    return { worldTab: "anime", cartoonSubTab: "cartoon2" };
  }
  if (raw === "spacetoon" || raw === "sp" || raw === "carateen") {
    return { worldTab: "spacetoon", cartoonSubTab: "cartoon2" };
  }
  if (raw === "animation" || raw === "aw-dubbed") {
    return { worldTab: "cartoon", cartoonSubTab: "animation" };
  }
  if (raw === "riyo_animation" || raw === "movies" || raw === "animation_movies") {
    return { worldTab: "cartoon", cartoonSubTab: "riyo_animation" };
  }
  if (raw === "cartoon" || raw === "arabic-toons") {
    return { worldTab: "cartoon", cartoonSubTab: "cartoon" };
  }
  if (raw === "cartoon3" || raw === "laroza") {
    return { worldTab: "cartoon", cartoonSubTab: "cartoon3" };
  }
  if (raw === "cartoon2" || raw === "sd2" || raw === "stardima") {
    return { worldTab: "cartoon", cartoonSubTab: "cartoon2" };
  }
  return { worldTab: "home", cartoonSubTab: "cartoon2" };
}

/**
 * Filters watch history to dubbed entries only, deduplicating by series key
 * while keeping the most recently watched episode first.
 */
export function filterDubbedContinueWatching(history, limit = 16) {
  if (!Array.isArray(history) || history.length === 0) return [];
  const sorted = [...history]
    .filter((item) => item && typeof item === "object" && DUBBED_HISTORY_KINDS.has(String(item.contentKind || "")))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

  const seenSeries = new Set();
  const out = [];
  for (const item of sorted) {
    const dedupeKey = `${item.contentKind}:${String(item.contentKey || item.animeId || item.title || "").trim().toLowerCase()}`;
    if (!dedupeKey || seenSeries.has(dedupeKey)) continue;
    seenSeries.add(dedupeKey);

    const pos = Number(item.position) || 0;
    const dur = Number(item.duration) || 0;
    const progressPercent =
      dur > 10 && pos > 0
        ? Math.max(4, Math.min(100, Math.round((pos / dur) * 100)))
        : 0;

    out.push({
      item,
      progressPercent,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Interleaves top items with valid posters across dubbed providers into a crisp
 * curated Hero Banner carousel (up to `maxSlides`, default 7).
 */
export function buildDubbedHeroSlides(buckets, maxSlides = 7) {
  if (!buckets || typeof buckets !== "object") return [];
  const queues = [
    Array.isArray(buckets.animezid) ? buckets.animezid : [],
    Array.isArray(buckets.spacetoon) ? buckets.spacetoon : [],
    Array.isArray(buckets.cartoon2) ? buckets.cartoon2 : [],
    Array.isArray(buckets.animation) ? buckets.animation : [],
  ];
  const cursors = queues.map(() => 0);
  const seenTitles = new Set();
  const slides = [];

  const normKey = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/\s+/g, " ")
      .trim();

  let progressed = true;
  while (slides.length < maxSlides && progressed) {
    progressed = false;
    for (let q = 0; q < queues.length && slides.length < maxSlides; q++) {
      const list = queues[q];
      while (cursors[q] < list.length) {
        const cand = list[cursors[q]++];
        if (!cand || !cand.title || !cand.poster) continue;
        const k = normKey(cand.title);
        if (!k || seenTitles.has(k)) continue;
        seenTitles.add(k);
        slides.push(cand);
        progressed = true;
        break;
      }
    }
  }
  return slides;
}

/**
 * Resolves hardware Back / TV Remote Back inside Dubbed World deterministically:
 * 1. Close Drawer if open
 * 2. Close Search if open
 * 3. Return to Dubbed World Home if currently on a sub-tab
 * 4. Exit Dubbed World back to ANIME NOVA main home
 */
export function resolveDubbedWorldBackAction({ drawerOpen, searchOpen, worldTab }) {
  if (drawerOpen) return "close-drawer";
  if (searchOpen) return "close-search";
  if (worldTab && worldTab !== "home") return "go-dubbed-home";
  return "exit-world";
}
