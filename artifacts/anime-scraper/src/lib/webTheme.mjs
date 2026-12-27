export const WEB_THEME_STORAGE_KEY = "pref-theme";
export const WEB_POSTER_SIZE_KEY = "nova-web-poster-size";
export const WEB_PREFS_EVENT = "nova-web-prefs-change";

export const WEB_THEMES = {
  dark: {
    id: "dark",
    label: "داكن سينمائي",
    desc: "مريح للعين بتباين هادئ للمشاهدة الطويلة",
    swatch: "#161B26",
    accentSwatch: "#38BDF8",
    isLight: false,
    vars: {
      "--bg-base": "#0A0D14",
      "--bg-surface": "#111622",
      "--bg-card": "#151B28",
      "--bg-elevated": "#1D2536",
      "--bg-hover": "#232D42",
      "--text-main": "#F1F5F9",
      "--text-secondary": "#CBD5E1",
      "--text-muted": "#94A3B8",
      "--border-subtle": "rgba(255, 255, 255, 0.08)",
      "--border-strong": "rgba(255, 255, 255, 0.14)",
      "--accent-primary": "#38BDF8",
      "--accent-home": "#38BDF8",
      "--accent-btn": "#0284C7",
      "--accent-btn-hover": "#0369A1",
      "--accent-btn-text": "#FFFFFF",
      "--accent-soft": "rgba(56, 189, 248, 0.12)",
      "--accent-gold": "#FBBF24",
      "--header-bg": "rgba(10, 13, 20, 0.86)",
      "--background": "222 33% 6%",
      "--foreground": "210 40% 96%",
      "--card": "221 31% 12%",
      "--card-foreground": "210 40% 96%",
      "--popover": "221 31% 11%",
      "--popover-foreground": "210 40% 96%",
      "--primary": "199 89% 48%",
      "--primary-foreground": "0 0% 100%",
      "--secondary": "221 28% 16%",
      "--secondary-foreground": "210 40% 96%",
      "--muted": "221 26% 15%",
      "--muted-foreground": "215 20% 65%",
      "--accent": "199 89% 48%",
      "--accent-foreground": "0 0% 100%",
      "--border": "217 20% 18%",
      "--input": "217 20% 18%",
      "--ring": "199 89% 48%",
    },
  },
  vivid: {
    id: "vivid",
    label: "ألوان حادة (حيوي)",
    desc: "تباين قوي وألوان واضحة ونابضة",
    swatch: "#0E1525",
    accentSwatch: "#2563EB",
    isLight: false,
    vars: {
      "--bg-base": "#070B14",
      "--bg-surface": "#0E1525",
      "--bg-card": "#131D33",
      "--bg-elevated": "#1B2947",
      "--bg-hover": "#23355C",
      "--text-main": "#FFFFFF",
      "--text-secondary": "#E2E8F0",
      "--text-muted": "#93A8C8",
      "--border-subtle": "rgba(96, 165, 250, 0.18)",
      "--border-strong": "rgba(96, 165, 250, 0.32)",
      "--accent-primary": "#60A5FA",
      "--accent-home": "#FACC15",
      "--accent-btn": "#2563EB",
      "--accent-btn-hover": "#1D4ED8",
      "--accent-btn-text": "#FFFFFF",
      "--accent-soft": "rgba(37, 99, 235, 0.18)",
      "--accent-gold": "#FACC15",
      "--header-bg": "rgba(7, 11, 20, 0.90)",
      "--background": "222 48% 5%",
      "--foreground": "0 0% 100%",
      "--card": "221 45% 14%",
      "--card-foreground": "0 0% 100%",
      "--popover": "221 45% 12%",
      "--popover-foreground": "0 0% 100%",
      "--primary": "221 83% 53%",
      "--primary-foreground": "0 0% 100%",
      "--secondary": "221 44% 18%",
      "--secondary-foreground": "0 0% 100%",
      "--muted": "221 40% 16%",
      "--muted-foreground": "216 32% 68%",
      "--accent": "221 83% 53%",
      "--accent-foreground": "0 0% 100%",
      "--border": "217 45% 22%",
      "--input": "217 45% 22%",
      "--ring": "217 91% 60%",
    },
  },
  amoled: {
    id: "amoled",
    label: "أسود نقي (AMOLED)",
    desc: "خلفية سوداء عميقة لتوفير البطارية",
    swatch: "#000000",
    accentSwatch: "#38BDF8",
    isLight: false,
    vars: {
      "--bg-base": "#000000",
      "--bg-surface": "#090B0F",
      "--bg-card": "#0F1218",
      "--bg-elevated": "#171C24",
      "--bg-hover": "#1F2631",
      "--text-main": "#F8FAFC",
      "--text-secondary": "#CBD5E1",
      "--text-muted": "#8B97AA",
      "--border-subtle": "rgba(255, 255, 255, 0.09)",
      "--border-strong": "rgba(255, 255, 255, 0.16)",
      "--accent-primary": "#38BDF8",
      "--accent-home": "#38BDF8",
      "--accent-btn": "#0284C7",
      "--accent-btn-hover": "#0369A1",
      "--accent-btn-text": "#FFFFFF",
      "--accent-soft": "rgba(56, 189, 248, 0.13)",
      "--accent-gold": "#FBBF24",
      "--header-bg": "rgba(0, 0, 0, 0.90)",
      "--background": "0 0% 0%",
      "--foreground": "210 40% 98%",
      "--card": "220 23% 8%",
      "--card-foreground": "210 40% 98%",
      "--popover": "220 23% 7%",
      "--popover-foreground": "210 40% 98%",
      "--primary": "199 89% 48%",
      "--primary-foreground": "0 0% 100%",
      "--secondary": "220 20% 12%",
      "--secondary-foreground": "210 40% 98%",
      "--muted": "220 18% 11%",
      "--muted-foreground": "215 16% 60%",
      "--accent": "199 89% 48%",
      "--accent-foreground": "0 0% 100%",
      "--border": "215 16% 16%",
      "--input": "215 16% 16%",
      "--ring": "199 89% 48%",
    },
  },
  light: {
    id: "light",
    label: "فاتح مريح",
    desc: "خلفية نهارية هادئة ونصوص عالية الوضوح",
    swatch: "#F4F6FA",
    accentSwatch: "#0284C7",
    isLight: true,
    vars: {
      "--bg-base": "#F4F6FA",
      "--bg-surface": "#EBF0F6",
      "--bg-card": "#FFFFFF",
      "--bg-elevated": "#E3E9F2",
      "--bg-hover": "#DAE2EE",
      "--text-main": "#0F172A",
      "--text-secondary": "#334155",
      "--text-muted": "#64748B",
      "--border-subtle": "rgba(15, 23, 42, 0.09)",
      "--border-strong": "rgba(15, 23, 42, 0.16)",
      "--accent-primary": "#0284C7",
      "--accent-home": "#0284C7",
      "--accent-btn": "#0284C7",
      "--accent-btn-hover": "#0369A1",
      "--accent-btn-text": "#FFFFFF",
      "--accent-soft": "rgba(2, 132, 199, 0.10)",
      "--accent-gold": "#D97706",
      "--header-bg": "rgba(244, 246, 250, 0.90)",
      "--background": "220 33% 97%",
      "--foreground": "222 47% 11%",
      "--card": "0 0% 100%",
      "--card-foreground": "222 47% 11%",
      "--popover": "0 0% 100%",
      "--popover-foreground": "222 47% 11%",
      "--primary": "200 98% 39%",
      "--primary-foreground": "0 0% 100%",
      "--secondary": "214 32% 91%",
      "--secondary-foreground": "222 47% 11%",
      "--muted": "214 32% 93%",
      "--muted-foreground": "215 16% 47%",
      "--accent": "200 98% 39%",
      "--accent-foreground": "0 0% 100%",
      "--border": "214 25% 86%",
      "--input": "214 25% 86%",
      "--ring": "200 98% 39%",
    },
  },
};

export function normalizeWebTheme(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "vivid" || val === "blue" || val === "violet") return "vivid";
  if (val === "amoled") return "amoled";
  if (val === "light" || val === "white") return "light";
  return "dark";
}

export function normalizePosterSize(raw) {
  return String(raw || "").trim().toLowerCase() === "large" ? "large" : "normal";
}

export function getPosterGridClasses(posterSize) {
  const size = normalizePosterSize(posterSize);
  if (size === "large") {
    return "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-4 sm:gap-5";
  }
  return "grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-4";
}

export function classifyAppOnlyPath(pathname) {
  const path = String(pathname || "").trim().toLowerCase();
  if (path.startsWith("/manga")) {
    return {
      isAppOnly: true,
      category: "manga",
      badge: "حصري للتطبيق",
      title: "قسم المانجا والمانهوا حصري للتطبيق",
      subtitle:
        "قراءة فصول المانجا اليابانية والمانهوا الملونة متاحة بالكامل وحصرياً داخل تطبيق انمي نوفا الرسمي للأندرويد وشاشات التلفاز الذكية.",
    };
  }
  if (path.startsWith("/spacetoon")) {
    return {
      isAppOnly: true,
      category: "spacetoon",
      badge: "حصري للتطبيق",
      title: "قسم سبيستون والكرتون حصري للتطبيق",
      subtitle:
        "مكتبة مسلسلات سبيستون الكلاسيكية والمدبلجة متاحة بالكامل وحصرياً داخل تطبيق انمي نوفا الرسمي مع بث سريع وإمكانية التحميل.",
    };
  }
  if (path.startsWith("/animation")) {
    return {
      isAppOnly: true,
      category: "animation",
      badge: "حصري للتطبيق",
      title: "قسم الأنيميشن والكرتون حصري للتطبيق",
      subtitle:
        "أفلام ومسلسلات الأنيميشن والكرتون المدبلج والمترجم متاحة بالكامل وحصرياً داخل تطبيق انمي نوفا للأندرويد وAndroid TV.",
    };
  }
  if (
    path.startsWith("/cartoon") ||
    path.startsWith("/dubbed") ||
    path.startsWith("/aw-dubbed") ||
    path.startsWith("/stardima")
  ) {
    return {
      isAppOnly: true,
      category: "cartoon",
      badge: "حصري للتطبيق",
      title: "أقسام الكرتون والأنيميشن وسبيستون حصرية للتطبيق",
      subtitle:
        "جميع أقسام الكرتون المدبلج والمترجم والأنيميشن وسبيستون متوفرة بالكامل وحصرياً داخل تطبيق انمي نوفا الرسمي بدون إعلانات.",
    };
  }
  return {
    isAppOnly: false,
    category: "web",
    badge: "",
    title: "",
    subtitle: "",
  };
}

export function getSavedWebTheme() {
  if (typeof window === "undefined") return "dark";
  try {
    return normalizeWebTheme(window.localStorage.getItem(WEB_THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
}

export function getSavedPosterSize() {
  if (typeof window === "undefined") return "normal";
  try {
    return normalizePosterSize(window.localStorage.getItem(WEB_POSTER_SIZE_KEY));
  } catch {
    return "normal";
  }
}

export function applyWebTheme(rawTheme) {
  const id = normalizeWebTheme(rawTheme);
  const spec = WEB_THEMES[id];
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.setAttribute("data-theme", id);
    if (spec.isLight) {
      root.classList.remove("dark");
    } else {
      root.classList.add("dark");
    }
    for (const [k, v] of Object.entries(spec.vars)) {
      root.style.setProperty(k, v);
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", spec.vars["--bg-base"]);
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(WEB_THEME_STORAGE_KEY, id);
    } catch {}
    window.dispatchEvent(new CustomEvent(WEB_PREFS_EVENT, { detail: { theme: id } }));
  }
  return id;
}

export function setSavedPosterSize(rawSize) {
  const size = normalizePosterSize(rawSize);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(WEB_POSTER_SIZE_KEY, size);
    } catch {}
    window.dispatchEvent(new CustomEvent(WEB_PREFS_EVENT, { detail: { posterSize: size } }));
  }
  return size;
}
