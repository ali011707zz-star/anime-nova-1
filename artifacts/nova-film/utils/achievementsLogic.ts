// NOVA FILM achievements: two film-scope tracks (works + episodes/movies).
export type BadgeTier = "bronze" | "silver" | "gold" | "legendary";

export interface AchievementStatsInput {
  worksCount: number;
  episodesWatched: number;
}

export interface MilestoneDef {
  id: string;
  track: "works" | "episodes";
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
  track: "works" | "episodes";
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
  worksCount: number;
  episodesWatched: number;
  worksTrack: TrackStatus;
  episodesTrack: TrackStatus;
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

export const WORKS_MILESTONES: MilestoneDef[] = [
  { id: "film_works_5", track: "works", target: 5, title: "شاهدت 5 أعمال", badgeTitle: "متابع سينمائي", tier: "bronze", icon: "film" },
  { id: "film_works_15", track: "works", target: 15, title: "شاهدت 15 عملاً", badgeTitle: "هاوي أفلام ودراما", tier: "bronze", icon: "tv" },
  { id: "film_works_35", track: "works", target: 35, title: "شاهدت 35 عملاً", badgeTitle: "ناقد صاعد", tier: "silver", icon: "flame" },
  { id: "film_works_75", track: "works", target: 75, title: "شاهدت 75 عملاً", badgeTitle: "خبير الشاشة", tier: "silver", icon: "sparkles" },
  { id: "film_works_150", track: "works", target: 150, title: "شاهدت 150 عملاً", badgeTitle: "مخضرم نوفا فيلم", tier: "gold", icon: "medal" },
  { id: "film_works_300", track: "works", target: 300, title: "شاهدت 300 عمل", badgeTitle: "سيد السينما", tier: "gold", icon: "trophy" },
  { id: "film_works_500", track: "works", target: 500, title: "شاهدت 500 عمل", badgeTitle: "أسطورة نوفا فيلم", tier: "legendary", icon: "star" },
  { id: "film_works_1000", track: "works", target: 1000, title: "شاهدت 1000 عمل", badgeTitle: "إمبراطور الشاشة", tier: "legendary", icon: "diamond" },
];

export const EPISODES_MILESTONES: MilestoneDef[] = [
  { id: "film_eps_10", track: "episodes", target: 10, title: "أكملت 10 حلقات/أفلام", badgeTitle: "بداية الماراثون", tier: "bronze", icon: "play-circle" },
  { id: "film_eps_50", track: "episodes", target: 50, title: "أكملت 50 حلقة/فيلماً", badgeTitle: "متابع نشط", tier: "bronze", icon: "flash" },
  { id: "film_eps_150", track: "episodes", target: 150, title: "أكملت 150 حلقة/فيلماً", badgeTitle: "عدّاء الحلقات", tier: "silver", icon: "flame" },
  { id: "film_eps_400", track: "episodes", target: 400, title: "أكملت 400 حلقة/فيلم", badgeTitle: "محترف المشاهدة", tier: "silver", icon: "rocket" },
  { id: "film_eps_1000", track: "episodes", target: 1000, title: "أكملت 1000 حلقة/فيلم", badgeTitle: "ملك المشاهدة", tier: "gold", icon: "crown" },
  { id: "film_eps_2500", track: "episodes", target: 2500, title: "أكملت 2500 حلقة/فيلم", badgeTitle: "أسطورة المشاهدة", tier: "legendary", icon: "diamond" },
];

function evaluateTrack(
  track: "works" | "episodes",
  count: number,
  milestones: MilestoneDef[],
  label: string,
  unitSingular: string,
  unitPlural: string,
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
  const worksCount = Math.max(0, Math.floor(stats.worksCount || 0));
  const episodesWatched = Math.max(0, Math.floor(stats.episodesWatched || 0));
  const worksRes = evaluateTrack("works", worksCount, WORKS_MILESTONES, "مسار الأعمال", "عمل", "أعمال");
  const epsRes = evaluateTrack("episodes", episodesWatched, EPISODES_MILESTONES, "مسار الحلقات والأفلام", "حلقة/فيلم", "حلقات/أفلام");
  const unlockedItems = [...worksRes.unlocked].reverse().concat([...epsRes.unlocked].reverse());
  const wTop = worksRes.status.currentMilestone;
  const eTop = epsRes.status.currentMilestone;
  let primary: UnlockedAchievement | null = wTop;
  if (eTop && (!wTop || eTop.target / epsRes.status.maxTarget > wTop.target / worksRes.status.maxTarget)) {
    primary = eTop;
  }
  return {
    worksCount,
    episodesWatched,
    worksTrack: worksRes.status,
    episodesTrack: epsRes.status,
    unlockedItems,
    highestBadgeTitle: primary ? primary.badgeTitle : null,
    highestTier: primary ? primary.tier : null,
    totalUnlocked: unlockedItems.length,
  };
}

export function resolveActiveBadgeTitle(
  summary: AchievementSummary,
  storedPreference: string | null,
): string | null {
  if (storedPreference === "__none__") return null;
  if (storedPreference) {
    const valid = summary.unlockedItems.some((it) => it.badgeTitle === storedPreference);
    if (valid) return storedPreference;
  }
  return summary.highestBadgeTitle;
}
