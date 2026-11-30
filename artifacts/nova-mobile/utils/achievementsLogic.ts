export type BadgeTier = "bronze" | "silver" | "gold" | "legendary";

export interface AchievementStatsInput {
  episodesWatched: number;
  chaptersRead: number;
  favoritesCount: number;
  ratingsCount: number;
  customListsCount: number;
  savedClipsCount: number;
}

export interface AchievementItem {
  id: string;
  title: string;
  badgeTitle: string;
  description: string;
  icon: string;
  tier: BadgeTier;
  xp: number;
  current: number;
  target: number;
  progress: number;
  unlocked: boolean;
}

export interface AchievementSummary {
  totalXp: number;
  level: number;
  rankTitle: string;
  rankColor: string;
  nextLevelXp: number;
  levelProgress: number;
  unlockedCount: number;
  totalCount: number;
  items: AchievementItem[];
}

export const TIER_COLORS: Record<BadgeTier, { bg: string; border: string; text: string; label: string }> = {
  bronze: { bg: "rgba(217,119,6,0.14)", border: "rgba(217,119,6,0.42)", text: "#F59E0B", label: "برونزي" },
  silver: { bg: "rgba(148,163,184,0.15)", border: "rgba(148,163,184,0.42)", text: "#CBD5E1", label: "فضي" },
  gold: { bg: "rgba(234,179,8,0.16)", border: "rgba(250,204,21,0.48)", text: "#FACC15", label: "ذهبي" },
  legendary: { bg: "rgba(139,92,246,0.20)", border: "rgba(167,139,250,0.55)", text: "#C4B5FD", label: "أسطوري" },
};

const RANKS: Array<{ minXp: number; title: string; color: string }> = [
  { minXp: 0, title: "متابع جديد", color: "#94A3B8" },
  { minXp: 150, title: "هاوي أنمي", color: "#38BDF8" },
  { minXp: 400, title: "أوتاكو متمرس", color: "#34D399" },
  { minXp: 750, title: "خبير السلاسل", color: "#F59E0B" },
  { minXp: 1200, title: "أسطورة NOVA", color: "#A78BFA" },
  { minXp: 1800, title: "إمبراطور الأنمي", color: "#F472B6" },
];

export function computeAchievements(stats: AchievementStatsInput): AchievementSummary {
  const eps = Math.max(0, Math.floor(stats.episodesWatched || 0));
  const chs = Math.max(0, Math.floor(stats.chaptersRead || 0));
  const favs = Math.max(0, Math.floor(stats.favoritesCount || 0));
  const ratings = Math.max(0, Math.floor(stats.ratingsCount || 0));
  const lists = Math.max(0, Math.floor(stats.customListsCount || 0));
  const clips = Math.max(0, Math.floor(stats.savedClipsCount || 0));
  const bothWorlds = eps >= 1 && chs >= 1 ? 1 : 0;

  const defs: Array<Omit<AchievementItem, "progress" | "unlocked">> = [
    { id: "first_ep", title: "بداية الرحلة", badgeTitle: "بداية الأوتاكو", description: "شاهد أول حلقة أنمي في التطبيق", icon: "play-circle", tier: "bronze", xp: 60, current: eps, target: 1 },
    { id: "anime_10", title: "عاشق الأنمي", badgeTitle: "عاشق الأنمي", description: "أكمل مشاهدة 10 حلقات", icon: "flame", tier: "silver", xp: 140, current: eps, target: 10 },
    { id: "anime_50", title: "ماراثوني متمرس", badgeTitle: "ملك الماراثون", description: "أكمل مشاهدة 50 حلقة", icon: "trophy", tier: "gold", xp: 300, current: eps, target: 50 },
    { id: "anime_150", title: "أسطورة الأوتاكو", badgeTitle: "أسطورة الأوتاكو", description: "أكمل مشاهدة 150 حلقة", icon: "diamond", tier: "legendary", xp: 550, current: eps, target: 150 },
    { id: "manga_1", title: "قارئ جديد", badgeTitle: "قارئ مانجا", description: "اقرأ أول فصل مانجا أو مانهوا", icon: "book", tier: "bronze", xp: 60, current: chs, target: 1 },
    { id: "manga_20", title: "قارئ المانهوا", badgeTitle: "عاشق المانهوا", description: "اقرأ 20 فصلاً", icon: "library", tier: "silver", xp: 160, current: chs, target: 20 },
    { id: "manga_80", title: "ملك الفصول", badgeTitle: "ملك الفصول", description: "اقرأ 80 فصلاً", icon: "ribbon", tier: "gold", xp: 320, current: chs, target: 80 },
    { id: "collector_15", title: "مكتبة عامرة", badgeTitle: "جامع الكنوز", description: "أضف 15 عملاً إلى قائمتك", icon: "bookmarks", tier: "silver", xp: 120, current: favs, target: 15 },
    { id: "critic_5", title: "ناقد أنمي", badgeTitle: "ناقد خبير", description: "قيّم 5 أعمال مختلفة", icon: "star", tier: "silver", xp: 120, current: ratings, target: 5 },
    { id: "organizer_2", title: "منظّم بارع", badgeTitle: "منسّق القوائم", description: "أنشئ قائمتين مخصصتين", icon: "folder-open", tier: "bronze", xp: 90, current: lists, target: 2 },
    { id: "clip_hunter", title: "صيّاد اللقطات", badgeTitle: "صيّاد اللقطات", description: "احفظ 3 لقطات مفضلة من المانهوا", icon: "camera", tier: "silver", xp: 110, current: clips, target: 3 },
    { id: "dual_master", title: "عالمَي الأنمي والمانجا", badgeTitle: "بطل العالَمين", description: "شاهد أنمي واقرأ مانجا في نفس الحساب", icon: "sparkles", tier: "gold", xp: 180, current: bothWorlds, target: 1 },
  ];

  const items: AchievementItem[] = defs.map((d) => {
    const progress = Math.min(1, d.target > 0 ? d.current / d.target : 0);
    return { ...d, progress, unlocked: d.current >= d.target };
  });

  const unlockedXp = items.reduce((acc, it) => acc + (it.unlocked ? it.xp : 0), 0);
  const activityXp = Math.min(400, eps * 2 + chs * 2);
  const totalXp = unlockedXp + activityXp;

  let rankIdx = 0;
  for (let i = 0; i < RANKS.length; i++) {
    if (totalXp >= RANKS[i].minXp) rankIdx = i;
  }
  const currentRank = RANKS[rankIdx];
  const nextRank = RANKS[rankIdx + 1] || null;
  const nextLevelXp = nextRank ? nextRank.minXp : currentRank.minXp;
  const levelProgress = nextRank
    ? Math.max(0, Math.min(1, (totalXp - currentRank.minXp) / Math.max(1, nextRank.minXp - currentRank.minXp)))
    : 1;

  return {
    totalXp,
    level: rankIdx + 1,
    rankTitle: currentRank.title,
    rankColor: currentRank.color,
    nextLevelXp,
    levelProgress,
    unlockedCount: items.filter((i) => i.unlocked).length,
    totalCount: items.length,
    items,
  };
}
