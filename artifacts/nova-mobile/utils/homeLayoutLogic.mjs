export const DEFAULT_HOME_SECTIONS = [
  {
    id: "hero",
    title: "مميز هذا الموسم",
    subtitle: "البانر الرئيسي في أعلى الصفحة",
    icon: "sparkles-outline",
    accent: "#F59E0B",
  },
  {
    id: "continue",
    title: "متابعة المشاهدة",
    subtitle: "أكمل حلقاتك من حيث توقفت",
    icon: "play-circle-outline",
    accent: "#FB7185",
  },
  {
    id: "todayEps",
    title: "حلقات وفصول جديدة",
    subtitle: "أحدث الإضافات اليومية للأنمي والمانجا",
    icon: "flame-outline",
    accent: "#F97316",
  },
  {
    id: "dubbedUnified",
    title: "الأعمال المدبلجة",
    subtitle: "أنمي وأنيميشن وكرتون مدبلج بالعربية",
    icon: "mic-outline",
    accent: "#38BDF8",
  },
  {
    id: "mangaUnified",
    title: "المانجا والمانهوا",
    subtitle: "أحدث الفصول المترجمة (الهاتف واللوحي)",
    icon: "book-outline",
    accent: "#A78BFA",
  },
  {
    id: "animeUnified",
    title: "الأنميات",
    subtitle: "موسمية، أكثر شعبية، أفلام وإيسيكاي",
    icon: "tv-outline",
    accent: "#34D399",
  },
  {
    id: "popularCharacters",
    title: "الشخصيات الأكثر شعبية",
    subtitle: "استكشف أبرز شخصيات الأنمي وتفاصيلها",
    icon: "people-outline",
    accent: "#F472B6",
  },
  {
    id: "latestNews",
    title: "آخر الأخبار",
    subtitle: "مستجدات الأنمي والمواسم القادمة",
    icon: "newspaper-outline",
    accent: "#60A5FA",
  },
];

const VALID_IDS = new Set(DEFAULT_HOME_SECTIONS.map((s) => s.id));

export function createDefaultHomeLayout() {
  return DEFAULT_HOME_SECTIONS.map((s) => ({ id: s.id, visible: true }));
}

export function normalizeHomeLayout(raw) {
  const seen = new Set();
  const result = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const id = typeof entry?.id === "string" ? entry.id : "";
      if (!id || !VALID_IDS.has(id) || seen.has(id)) continue;
      seen.add(id);
      result.push({ id, visible: entry.visible !== false });
    }
  }
  for (const def of DEFAULT_HOME_SECTIONS) {
    if (!seen.has(def.id)) {
      result.push({ id: def.id, visible: true });
    }
  }
  if (!result.some((item) => item.visible)) {
    result[0] = { ...result[0], visible: true };
  }
  return result;
}

export function moveHomeSection(layout, id, direction) {
  const normalized = normalizeHomeLayout(layout);
  const idx = normalized.findIndex((item) => item.id === id);
  if (idx === -1) return normalized;
  const targetIdx = direction === "up" ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= normalized.length) return normalized;
  const copy = [...normalized];
  const [item] = copy.splice(idx, 1);
  copy.splice(targetIdx, 0, item);
  return copy;
}

export function toggleHomeSection(layout, id) {
  const normalized = normalizeHomeLayout(layout);
  const target = normalized.find((item) => item.id === id);
  if (!target) return normalized;
  const visibleCount = normalized.filter((item) => item.visible).length;
  if (target.visible && visibleCount <= 1) {
    return normalized;
  }
  return normalized.map((item) =>
    item.id === id ? { ...item, visible: !item.visible } : item,
  );
}

export function isHomeSectionVisible(layout, id) {
  const normalized = normalizeHomeLayout(layout);
  const found = normalized.find((item) => item.id === id);
  return found ? found.visible : true;
}

export function orderHomeItems(items, layout) {
  const normalized = normalizeHomeLayout(layout);
  const rankMap = new Map();
  const visibleSet = new Set();
  normalized.forEach((item, index) => {
    rankMap.set(item.id, index);
    if (item.visible) visibleSet.add(item.id);
  });
  return (Array.isArray(items) ? items : [])
    .filter((section) => {
      const kind = section?.kind;
      if (!rankMap.has(kind)) return true;
      return visibleSet.has(kind);
    })
    .slice()
    .sort((a, b) => {
      const ra = rankMap.has(a?.kind) ? rankMap.get(a.kind) : 999;
      const rb = rankMap.has(b?.kind) ? rankMap.get(b.kind) : 999;
      return ra - rb;
    });
}
