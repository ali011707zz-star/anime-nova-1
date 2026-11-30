export type BadgeTier = "bronze" | "silver" | "gold" | "legendary";

export interface AchievementStatsInput {
  animeCount: number;
  mangaCount: number;
}

export interface MilestoneDef {
  id: string;
  track: "anime" | "manga";
  target: number;
  title: string;
  badgeTitle: string;
  tier: BadgeTier;
  icon: string;
}

export interface UnlockedAchievement extends MilestoneDef {
  unlockedAtProgress: number;
}

export interface TrackStatus {
  track: "anime" | "manga";
  label: string;
  unitSingular: string;
  unitPlural: string;
  count: number;
  currentMilestone: UnlockedAchievement | null;
  nextMilestone: MilestoneDef | null;
  progressToNext: number;
  maxTarget: number;
}

export interface AchievementSummary {
  animeCount: number;
  mangaCount: number;
  animeTrack: TrackStatus;
  mangaTrack: TrackStatus;
  unlockedItems: UnlockedAchievement[];
  highestBadgeTitle: string | null;
  highestTier: BadgeTier | null;
  totalUnlocked: number;
}

export const TIER_COLORS: Record<BadgeTier, { bg: string; border: string; text: string; label: string }> = {
  bronze: { bg: "rgba(217,119,6,0.14)", border: "rgba(217,119,6,0.42)", text: "#F59E0B", label: "برونزي" },
  silver: { bg: "rgba(148,163,184,0.15)", border: "rgba(148,163,184,0.42)", text: "#CBD5E1", label: "فضي" },
  gold: { bg: "rgba(234,179,8,0.16)", border: "rgba(250,204,21,0.48)", text: "#FACC15", label: "ذهبي" },
  legendary: { bg: "rgba(139,92,246,0.20)", border: "rgba(167,139,250,0.55)", text: "#C4B5FD", label: "أسطوري" },
};

export const ANIME_MILESTONES: MilestoneDef[] = [
  { id: "anime_5", track: "anime", target: 5, title: "شاهدت 5 أنميات", badgeTitle: "متابع أنمي", tier: "bronze", icon: "play-circle" },
  { id: "anime_15", track: "anime", target: 15, title: "شاهدت 15 أنمياً", badgeTitle: "هاوي أنمي", tier: "bronze", icon: "tv" },
  { id: "anime_35", track: "anime", target: 35, title: "شاهدت 35 أنمياً", badgeTitle: "أوتاكو نشط", tier: "silver", icon: "flame" },
  { id: "anime_75", track: "anime", target: 75, title: "شاهدت 75 أنمياً", badgeTitle: "خبير أنمي", tier: "silver", icon: "sparkles" },
  { id: "anime_150", track: "anime", target: 150, title: "شاهدت 150 أنمياً", badgeTitle: "مخضرم الأنمي", tier: "gold", icon: "medal" },
  { id: "anime_300", track: "anime", target: 300, title: "شاهدت 300 أنمي", badgeTitle: "سيد الأنمي", tier: "gold", icon: "trophy" },
  { id: "anime_500", track: "anime", target: 500, title: "شاهدت 500 أنمي", badgeTitle: "أسطورة الأنمي", tier: "legendary", icon: "star" },
  { id: "anime_750", track: "anime", target: 750, title: "شاهدت 750 أنمي", badgeTitle: "خالد الأنمي", tier: "legendary", icon: "planet" },
  { id: "anime_1000", track: "anime", target: 1000, title: "شاهدت 1000 أنمي", badgeTitle: "إمبراطور الأنمي", tier: "legendary", icon: "diamond" },
];

export const MANGA_MILESTONES: MilestoneDef[] = [
  { id: "manga_5", track: "manga", target: 5, title: "قرأت 5 أعمال مانجا", badgeTitle: "قارئ جديد", tier: "bronze", icon: "book" },
  { id: "manga_15", track: "manga", target: 15, title: "قرأت 15 عملاً", badgeTitle: "محب المانهوا", tier: "bronze", icon: "reader" },
  { id: "manga_40", track: "manga", target: 40, title: "قرأت 40 عملاً", badgeTitle: "متابع الفصول", tier: "silver", icon: "layers" },
  { id: "manga_80", track: "manga", target: 80, title: "قرأت 80 عملاً", badgeTitle: "خبير المانهوا", tier: "silver", icon: "library" },
  { id: "manga_150", track: "manga", target: 150, title: "قرأت 150 عملاً", badgeTitle: "سيد الصفحات", tier: "gold", icon: "ribbon" },
  { id: "manga_220", track: "manga", target: 220, title: "قرأت 220 عملاً", badgeTitle: "أسطورة المانهوا", tier: "legendary", icon: "flame" },
  { id: "manga_300", track: "manga", target: 300, title: "قرأت 300 عمل", badgeTitle: "ملك المانهوا", tier: "legendary", icon: "diamond" },
];

function evaluateTrack(
  track: "anime" | "manga",
  count: number,
  milestones: MilestoneDef[],
  label: string,
  unitSingular: string,
  unitPlural: string
): { status: TrackStatus; unlocked: UnlockedAchievement[] } {
  const safeCount = Math.max(0, Math.floor(count || 0));
  const unlocked: UnlockedAchievement[] = milestones
    .filter((m) => safeCount >= m.target)
    .map((m) => ({ ...m, unlockedAtProgress: safeCount }));

  const currentMilestone = unlocked.length > 0 ? unlocked[unlocked.length - 1] : null;
  const nextMilestone = milestones.find((m) => safeCount < m.target) || null;
  const prevTarget = currentMilestone ? currentMilestone.target : 0;
  const progressToNext = nextMilestone
    ? Math.max(0, Math.min(1, (safeCount - prevTarget) / Math.max(1, nextMilestone.target - prevTarget)))
    : 1;

  return {
    status: {
      track,
      label,
      unitSingular,
      unitPlural,
      count: safeCount,
      currentMilestone,
      nextMilestone,
      progressToNext,
      maxTarget: milestones[milestones.length - 1]?.target || 100,
    },
    unlocked,
  };
}

export function computeAchievements(stats: AchievementStatsInput): AchievementSummary {
  const animeCount = Math.max(0, Math.floor(stats.animeCount || 0));
  const mangaCount = Math.max(0, Math.floor(stats.mangaCount || 0));

  const animeRes = evaluateTrack("anime", animeCount, ANIME_MILESTONES, "مسار الأنمي", "أنمي", "أنميات");
  const mangaRes = evaluateTrack("manga", mangaCount, MANGA_MILESTONES, "مسار المانجا والمانهوا", "عمل", "أعمال");

  // Combine unlocked items sorted with newest/highest ratio first
  const unlockedItems = [...animeRes.unlocked.reverse(), ...mangaRes.unlocked.reverse()];

  // Highest badge favors anime current vs manga current by normalized completion ratio
  const aTop = animeRes.status.currentMilestone;
  const mTop = mangaRes.status.currentMilestone;
  let primary: UnlockedAchievement | null = aTop;
  if (mTop && (!aTop || mTop.target / mangaRes.status.maxTarget > aTop.target / animeRes.status.maxTarget)) {
    primary = mTop;
  }

  return {
    animeCount,
    mangaCount,
    animeTrack: animeRes.status,
    mangaTrack: mangaRes.status,
    unlockedItems,
    highestBadgeTitle: primary ? primary.badgeTitle : null,
    highestTier: primary ? primary.tier : null,
    totalUnlocked: unlockedItems.length,
  };
}

/**
 * Resolves the user's active badge automatically:
 * - If user explicitly turned badges off ("__none__"), returns null.
 * - If user explicitly chose a previously unlocked badge that is unlocked, keeps it.
 * - Otherwise automatically evolves to `summary.highestBadgeTitle` whenever new milestones unlock!
 */
export function resolveActiveBadgeTitle(
  summary: AchievementSummary,
  storedPreference: string | null
): string | null {
  if (storedPreference === "__none__") return null;
  if (storedPreference) {
    const valid = summary.unlockedItems.some((it) => it.badgeTitle === storedPreference);
    if (valid) return storedPreference;
  }
  return summary.highestBadgeTitle;
}
