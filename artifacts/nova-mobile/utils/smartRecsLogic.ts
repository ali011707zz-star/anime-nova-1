export interface SmartRecReason {
  hook: string;
  badge: string;
  accentColor: string;
  icon: "bulb-outline" | "flame-outline" | "planet-outline" | "heart-outline" | "eye-outline" | "sparkles-outline" | "flash-outline" | "trophy-outline";
}

interface SourceMediaLike {
  genres?: string[];
  tags?: Array<{ name?: string; rank?: number }>;
  averageScore?: number | null;
}

interface RecMediaLike {
  id?: number;
  genres?: string[];
  averageScore?: number | null;
}

interface RuleDef {
  matchTags?: string[];
  matchGenres?: string[];
  badge: string;
  hook: string;
  accentColor: string;
  icon: SmartRecReason["icon"];
}

const SMART_RULES: RuleDef[] = [
  {
    matchTags: ["anti-hero", "mind games", "philosophy", "conspiracy", "politics", "detective", "strategy", "crime"],
    matchGenres: ["Psychological", "Thriller"],
    badge: "ذكاء وتشويق",
    hook: "إذا أعجبك بسبب ذكاء الشخصيات والألعاب النفسية",
    accentColor: "#a855f7",
    icon: "bulb-outline",
  },
  {
    matchTags: ["mystery", "time manipulation", "time skip", "amnesia", "espionage"],
    matchGenres: ["Mystery"],
    badge: "غموض وتحقيق",
    hook: "إذا أعجبك بسبب الغموض وتقلبات القصة غير المتوقعة",
    accentColor: "#6366f1",
    icon: "eye-outline",
  },
  {
    matchTags: ["martial arts", "swordplay", "super power", "battle royale", "revenge", "shounen", "gore", "war"],
    matchGenres: ["Action"],
    badge: "معارك وحماس",
    hook: "إذا أعجبك بسبب المعارك الحماسية وتصاعد القوة",
    accentColor: "#f97316",
    icon: "flame-outline",
  },
  {
    matchTags: ["isekai", "magic", "demons", "dragons", "mythology", "dungeon", "cultivation", "dark fantasy"],
    matchGenres: ["Fantasy", "Adventure"],
    badge: "عالم خيالي",
    hook: "إذا أعجبك بسبب بناء العالم الخيالي والمغامرة",
    accentColor: "#06b6d4",
    icon: "planet-outline",
  },
  {
    matchTags: ["tragedy", "coming of age", "family life", "redemption", "bullying", "tearjerker"],
    matchGenres: ["Drama", "Romance"],
    badge: "دراما ومشاعر",
    hook: "إذا أعجبك بسبب العمق العاطفي وبناء الشخصيات",
    accentColor: "#ec4899",
    icon: "heart-outline",
  },
  {
    matchTags: ["cyberpunk", "space", "dystopian", "post-apocalyptic", "artificial intelligence", "mecha"],
    matchGenres: ["Sci-Fi", "Mecha"],
    badge: "خيال علمي",
    hook: "إذا أعجبك بسبب أجواء الخيال العلمي والعوالم المستقبلية",
    accentColor: "#0ea5e9",
    icon: "flash-outline",
  },
  {
    matchTags: ["parody", "slapstick", "surreal comedy", "iyashikei", "school"],
    matchGenres: ["Comedy", "Slice of Life"],
    badge: "أجواء ممتعة",
    hook: "إذا أعجبك بسبب خفة الظل والأجواء اليومية المريحة",
    accentColor: "#22c55e",
    icon: "sparkles-outline",
  },
  {
    matchTags: ["basketball", "football", "volleyball", "boxing", "athletics", "tournaments"],
    matchGenres: ["Sports"],
    badge: "تحدي ومنافسة",
    hook: "إذا أعجبك بسبب روح المنافسة والبطولات الحماسية",
    accentColor: "#eab308",
    icon: "trophy-outline",
  },
];

export function buildSmartRecReason(
  source: SourceMediaLike | null | undefined,
  rec: RecMediaLike | null | undefined,
  index = 0
): SmartRecReason {
  const srcGenres = new Set((source?.genres || []).map((g) => String(g)));
  const recGenres = new Set((rec?.genres || []).map((g) => String(g)));
  const topTags = (source?.tags || [])
    .filter((t) => (t?.rank ?? 0) >= 55 && t?.name)
    .map((t) => String(t.name).toLowerCase());

  // Score each rule: highest priority when both source & recommendation share the genre/tag DNA
  let bestRule: RuleDef | null = null;
  let bestScore = -1;

  for (let i = 0; i < SMART_RULES.length; i++) {
    const rule = SMART_RULES[i];
    let score = 0;
    const sharedGenre = (rule.matchGenres || []).some((g) => srcGenres.has(g) && recGenres.has(g));
    const recOnlyGenre = (rule.matchGenres || []).some((g) => recGenres.has(g));
    const srcOnlyGenre = (rule.matchGenres || []).some((g) => srcGenres.has(g));
    const tagHit = (rule.matchTags || []).some((tag) => topTags.includes(tag));

    if (sharedGenre) score += 5;
    if (tagHit && (sharedGenre || recOnlyGenre || recGenres.size === 0)) score += 4;
    if (recOnlyGenre) score += 2;
    if (srcOnlyGenre && recGenres.size === 0) score += 2;

    // Slight rotation tie-breaker by card index so adjacent recommendations feel varied
    if (score > 0 && (i % 3) === (index % 3)) score += 0.5;

    if (score > bestScore && score > 0) {
      bestScore = score;
      bestRule = rule;
    }
  }

  if (bestRule) {
    return {
      hook: bestRule.hook,
      badge: bestRule.badge,
      accentColor: bestRule.accentColor,
      icon: bestRule.icon,
    };
  }

  if ((rec?.averageScore ?? 0) >= 82) {
    return {
      hook: "تحفة بتقييم عالٍ ينصح بها محبّو هذا العمل",
      badge: "تقييم عالٍ",
      accentColor: "#f59e0b",
      icon: "trophy-outline",
    };
  }

  return {
    hook: "إذا أعجبك أسلوب القصة والأجواء العامة لهذا العمل",
    badge: "أجواء مشابهة",
    accentColor: "#38bdf8",
    icon: "sparkles-outline",
  };
}
