export type WrappedPeriod = "month" | "all";

export interface WrappedGenreStat {
  key: string;
  label: string;
  count: number;
  percent: number;
}

export interface WrappedTopWork {
  id: string;
  title: string;
  cover: string;
  mediaType: "anime" | "manga" | "dubbed";
  metricLabel: string;
}

export interface NovaWrappedSummary {
  period: WrappedPeriod;
  periodLabel: string;
  episodesWatched: number;
  uniqueAnimeCount: number;
  mangaWorksCount: number;
  favoritesCount: number;
  completedCount: number;
  estimatedHours: number;
  longestStreakDays: number;
  topGenres: WrappedGenreStat[];
  topWorks: WrappedTopWork[];
  personaTitle: string;
  personaSubtitle: string;
  hasData: boolean;
}

const GENRE_AR_LABELS: Record<string, string> = {
  Action: "أكشن",
  Adventure: "مغامرة",
  Comedy: "كوميديا",
  Drama: "دراما",
  Fantasy: "فانتازيا",
  Horror: "رعب",
  Mystery: "غموض",
  Romance: "رومانسي",
  "Sci-Fi": "خيال علمي",
  "Slice of Life": "حياة يومية",
  Sports: "رياضة",
  Supernatural: "خوارق",
  Thriller: "إثارة",
  Psychological: "نفسي",
  Mecha: "ميكا",
  Music: "موسيقى",
  Isekai: "إيسيكاي",
  School: "مدرسي",
};

const ARABIC_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];

function toDayKey(ts: number): string | null {
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function computeLongestStreakDays(timestamps: number[]): number {
  const uniqueDays = new Set<number>();
  for (const ts of timestamps) {
    const key = toDayKey(ts);
    if (!key) continue;
    const [y, m, d] = key.split("-").map(Number);
    uniqueDays.add(Math.floor(Date.UTC(y, m - 1, d) / 86_400_000));
  }
  if (uniqueDays.size === 0) return 0;
  const sorted = Array.from(uniqueDays).sort((a, b) => a - b);
  let best = 1;
  let current = 1;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === sorted[i - 1] + 1) {
      current += 1;
      if (current > best) best = current;
    } else {
      current = 1;
    }
  }
  return best;
}

export function computeNovaWrapped(input: {
  watchHistory: any[];
  favorites: any[];
  mangaWorksReadIds?: string[];
  period: WrappedPeriod;
  nowMs?: number;
}): NovaWrappedSummary {
  const now = new Date(input.nowMs ?? Date.now());
  const monthStartMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const periodLabel =
    input.period === "month"
      ? `ملخص ${ARABIC_MONTHS[now.getMonth()]} ${now.getFullYear()}`
      : "ملخص رحلتك الكاملة في نوفا";

  const inPeriod = (ts?: number) => {
    if (input.period === "all") return true;
    const num = Number(ts);
    return Number.isFinite(num) && num >= monthStartMs;
  };

  const history = (Array.isArray(input.watchHistory) ? input.watchHistory : []).filter((h) =>
    inPeriod(h?.updatedAt)
  );
  const favs = (Array.isArray(input.favorites) ? input.favorites : []).filter((f) =>
    inPeriod(f?.addedAt)
  );

  // Unique anime watched & approximate episodes watched
  const animeById = new Map<string, { title: string; cover: string; maxEp: number; mediaType: "anime" | "dubbed" }>();
  const activityTimestamps: number[] = [];

  for (const h of history) {
    const id = String(h?.animeId || h?.contentKey || "").trim();
    if (!id || id === "0") continue;
    const ep = Math.max(1, Number(h?.ep) || 1);
    const title = String(h?.titleAr || h?.english || h?.title || "عمل أنمي").trim();
    const cover = String(h?.thumbnail || "").trim();
    const mediaType: "anime" | "dubbed" =
      h?.contentKind && h.contentKind !== "anime" ? "dubbed" : "anime";
    const existing = animeById.get(id);
    if (!existing) {
      animeById.set(id, { title, cover, maxEp: ep, mediaType });
    } else {
      if (ep > existing.maxEp) existing.maxEp = ep;
      if (!existing.cover && cover) existing.cover = cover;
    }
    if (h?.updatedAt) activityTimestamps.push(Number(h.updatedAt));
  }

  let episodesWatched = 0;
  for (const item of animeById.values()) {
    episodesWatched += item.maxEp;
  }

  // Favorites, completed, genres, manga works
  const genreCounts = new Map<string, number>();
  const mangaIdSet = new Set<string>(
    input.period === "all" && Array.isArray(input.mangaWorksReadIds) ? input.mangaWorksReadIds : []
  );
  let completedCount = 0;

  for (const f of favs) {
    if (f?.addedAt) activityTimestamps.push(Number(f.addedAt));
    if (f?.watchStatus === "completed") completedCount += 1;
    if (f?.contentKind === "manga" || f?.mangaId) {
      mangaIdSet.add(String(f.mangaId || f.id));
    }
    if (Array.isArray(f?.genres)) {
      for (const g of f.genres) {
        const clean = String(g || "").trim();
        if (!clean) continue;
        genreCounts.set(clean, (genreCounts.get(clean) || 0) + 1);
      }
    }
  }

  const totalGenreHits = Array.from(genreCounts.values()).reduce((a, b) => a + b, 0);
  const topGenres: WrappedGenreStat[] = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([key, count]) => ({
      key,
      label: GENRE_AR_LABELS[key] || key,
      count,
      percent: totalGenreHits > 0 ? Math.max(8, Math.round((count / totalGenreHits) * 100)) : 0,
    }));

  // Top works (prioritize highest episode progress, then favorites)
  const topWorks: WrappedTopWork[] = Array.from(animeById.entries())
    .sort((a, b) => b[1].maxEp - a[1].maxEp)
    .slice(0, 5)
    .map(([id, item]) => ({
      id,
      title: item.title,
      cover: item.cover,
      mediaType: item.mediaType,
      metricLabel: `ح ${item.maxEp}`,
    }));

  if (topWorks.length < 5) {
    const existingIds = new Set(topWorks.map((w) => w.id));
    for (const f of favs) {
      const id = String(f?.mangaId || f?.id || "").trim();
      if (!id || existingIds.has(id)) continue;
      existingIds.add(id);
      topWorks.push({
        id,
        title: String(f?.titleAr || f?.english || f?.title || "عمل مفضل").trim(),
        cover: String(f?.thumbnail || "").trim(),
        mediaType: f?.contentKind === "manga" || f?.mangaId ? "manga" : "anime",
        metricLabel: f?.watchStatus === "completed" ? "مكتمل ✓" : "مفضل ★",
      });
      if (topWorks.length >= 5) break;
    }
  }

  const uniqueAnimeCount = animeById.size;
  const mangaWorksCount = mangaIdSet.size;
  const estimatedHours = Math.round((episodesWatched * 24) / 60);
  const longestStreakDays = computeLongestStreakDays(activityTimestamps);

  // Pick expressive Arabic persona title
  let personaTitle = "مستكشف النجوم";
  let personaSubtitle = "رحلتك في عالم الأنمي والمانجا بدأت للتو!";
  if (episodesWatched >= 120 || longestStreakDays >= 10) {
    personaTitle = "سيد الماراثون";
    personaSubtitle = "شغف لا يتوقف وساعات طويلة من المتابعة المتواصلة";
  } else if (mangaWorksCount >= 6 && mangaWorksCount >= uniqueAnimeCount) {
    personaTitle = "قارئ المانجا المخضرم";
    personaSubtitle = "تفضّل سحر الفصول والمانهوا أكثر من أي شيء آخر";
  } else if (completedCount >= 8) {
    personaTitle = "المنجز المثالي";
    personaSubtitle = "لا تترك عملاً دون أن تصل لنهايته الكاملة";
  } else if (topGenres[0]) {
    personaTitle = `عاشق ${topGenres[0].label}`;
    personaSubtitle = `ذوقك يميل بوضوح لأعمال ${topGenres[0].label} المميزة`;
  } else if (uniqueAnimeCount >= 5) {
    personaTitle = "صيّاد الأعمال المميزة";
    personaSubtitle = "تتنقل بين العوالم والحلقات بذوق متجدد";
  }

  const hasData = uniqueAnimeCount > 0 || favs.length > 0 || mangaWorksCount > 0;

  return {
    period: input.period,
    periodLabel,
    episodesWatched,
    uniqueAnimeCount,
    mangaWorksCount,
    favoritesCount: favs.length,
    completedCount,
    estimatedHours,
    longestStreakDays,
    topGenres,
    topWorks,
    personaTitle,
    personaSubtitle,
    hasData,
  };
}
