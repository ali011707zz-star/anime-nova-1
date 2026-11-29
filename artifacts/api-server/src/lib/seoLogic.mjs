export const SITE_BASE = "https://animenovaa.duckdns.org";
export const APP_VERSION = "1.0.10";
export const OFFICIAL_TELEGRAM_URL = "https://t.me/Anime_NOVA_0";
export const INDEXNOW_KEY = "animenova2576388indexnowkey2026";

export const SEO_DEFAULTS = {
  home: {
    title: "انمي نوفا | Anime Nova — الموقع الرسمي للأنمي والمانجا",
    description:
      "الموقع الرسمي لمنصة انمي نوفا (Anime Nova) لمشاهدة الأنمي المترجم والمدبلج والمانجا وسبيستون وتحميل التطبيق الرسمي للأندرويد مجاناً.",
    imageAlt: "انمي نوفا Anime Nova — الموقع والتطبيق الرسمي للأنمي والمانجا",
  },
  app: {
    title: "تحميل تطبيق انمي نوفا الرسمي | Anime Nova APK للأندرويد",
    description: `حمّل تطبيق انمي نوفا الرسمي (Anime Nova APK v${APP_VERSION}) للأندرويد وAndroid TV بكود Downloader 2576388 لمشاهدة الأنمي والمانجا وسبيستون مجاناً.`,
    imageAlt: "تحميل تطبيق انمي نوفا Anime Nova APK الرسمي للأندرويد و Android TV",
  },
};

export const OFFICIAL_FAQ_ITEMS = [
  {
    question: "ما هو موقع وتطبيق انمي نوفا (Anime Nova) الرسمي؟",
    answer:
      "انمي نوفا (أنمي نوفا - Anime Nova) هو الموقع والتطبيق العربي الرسمي لمشاهدة وتحميل الأنمي المترجم والمدبلج والدونغهوا، وقراءة المانجا والمانهوا، ومسلسلات سبيستون والكرتون بجودة FHD مجاناً وبدون إعلانات.",
  },
  {
    question: "كيف أحمّل تطبيق انمي نوفا APK للأندرويد؟",
    answer: `يمكنك تحميل تطبيق انمي نوفا الرسمي (Anime Nova APK v${APP_VERSION}) مباشرة من صفحة التحميل الرسمية ${SITE_BASE}/app بالضغط على زر تحميل نسخة الهاتف وتثبيت ملف Anime-Nova.apk مجاناً.`,
  },
  {
    question: "ما هو كود Downloader لتثبيت تطبيق انمي نوفا على التلفاز الذكي؟",
    answer:
      "لتثبيت تطبيق انمي نوفا (Anime Nova) على شاشات Android TV و Google TV و Fire TV، افتح تطبيق Downloader وأدخل الكود الرقمي 2576388 أو افتح الرابط المختصر aftv.news/2576388.",
  },
  {
    question: "هل تطبيق انمي نوفا (Anime Nova) مجاني وبدون إعلانات؟",
    answer:
      "نعم، تطبيق وموقع انمي نوفا مجاني بالكامل ويوفر بثاً مباشراً سريعاً وتحميلاً أوفلاين لجميع الأقسام وسيرفرات HLS بدون إعلانات منبثقة مزعجة.",
  },
];

const INDEXABLE_EXACT = new Set([
  "/",
  "/app",
  "/browse",
  "/manga",
  "/dubbed",
  "/aw-dubbed",
  "/spacetoon",
  "/cartoon",
  "/animation",
  "/latest",
  "/updates",
  "/schedule",
  "/seasons",
  "/upcoming",
]);

const NOINDEX_EXACT = new Set([
  "/search",
  "/watch",
  "/dubbed/watch",
  "/aw-dubbed/watch",
  "/stardima/servers",
  "/stardima/watch",
  "/auth",
  "/auth/callback",
  "/profile",
  "/settings",
  "/library",
  "/history",
  "/tv",
  "/comments",
  "/subscription",
  "/stats",
  "/download",
]);

export function normalizeSeoPath(rawPath) {
  const p = String(rawPath || "/").split("?")[0].split("#")[0] || "/";
  if (p === "/") return "/";
  const collapsed = p.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return collapsed || "/";
}

export function needsTrailingSlashRedirect(rawPath) {
  const pathOnly = String(rawPath || "/").split("?")[0];
  if (!pathOnly || pathOnly === "/") return false;
  if (pathOnly.startsWith("/api/") || pathOnly.startsWith("/assets/")) return false;
  return /\/+$/.test(pathOnly);
}

export function buildCanonicalUrl(cleanPath, base = SITE_BASE) {
  const norm = normalizeSeoPath(cleanPath);
  return norm === "/" ? `${base}/` : `${base}${norm}`;
}

export function buildHreflangTags(cleanPath, base = SITE_BASE) {
  const canonical = buildCanonicalUrl(cleanPath, base);
  return [
    { hrefLang: "ar", href: canonical },
    { hrefLang: "x-default", href: canonical },
  ];
}

export function buildIndexNowPayload(base = SITE_BASE) {
  const host = new URL(base).host;
  return {
    host,
    key: INDEXNOW_KEY,
    keyLocation: `${base}/${INDEXNOW_KEY}.txt`,
    urlList: [
      `${base}/`,
      `${base}/app`,
      `${base}/browse`,
      `${base}/manga`,
      `${base}/dubbed`,
      `${base}/spacetoon`,
      `${base}/cartoon`,
      `${base}/animation`,
      `${base}/latest`,
      `${base}/schedule`,
    ],
  };
}

/**
 * Classifies any SPA request path for SEO HTTP status and robots meta.
 * Prevents Soft-404s by returning status 404 + noindex on unknown routes,
 * and prevents index bloat by returning 200 + noindex on search/watch/private routes.
 */
export function classifySpaRoute(rawPath) {
  const cleanPath = normalizeSeoPath(rawPath);
  if (INDEXABLE_EXACT.has(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  if (NOINDEX_EXACT.has(cleanPath)) {
    return { kind: "noindex_ok", status: 200, robots: "noindex, follow", cleanPath };
  }
  // Dynamic indexable content pages
  if (/^\/anime\/\d+$/.test(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  if (/^\/manga\/[^/]+$/.test(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  if (/^\/dubbed\/[^/]+$/.test(cleanPath) || /^\/aw-dubbed\/[^/]+$/.test(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  if (/^\/stardima\/title\/[^/]+$/.test(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  if (/^\/episodes\/\d+$/.test(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  // Dynamic non-indexable player routes
  if (/^\/watch\/\d+$/.test(cleanPath)) {
    return { kind: "noindex_ok", status: 200, robots: "noindex, follow", cleanPath };
  }
  return { kind: "not_found", status: 404, robots: "noindex, nofollow", cleanPath };
}

export function buildPageJsonLd({
  base = SITE_BASE,
  cleanPath = "/",
  title = "",
  desc = "",
  ogImage = `${SITE_BASE}/opengraph.jpg`,
  animeName = "",
}) {
  const canonical = buildCanonicalUrl(cleanPath, base);
  const websiteNode = {
    "@type": "WebSite",
    "@id": `${base}/#website`,
    name: "انمي نوفا | Anime Nova",
    alternateName: [
      "انمي نوفا",
      "أنمي نوفا",
      "Anime Nova",
      "Anime NOVA",
      "موقع انمي نوفا",
      "تطبيق انمي نوفا",
    ],
    url: `${base}/`,
    inLanguage: "ar",
    publisher: { "@id": `${base}/#organization` },
    description: SEO_DEFAULTS.home.description,
    potentialAction: {
      "@type": "SearchAction",
      target: `${base}/search?q={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  };

  const orgNode = {
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name: "انمي نوفا | Anime Nova",
    alternateName: ["انمي نوفا", "أنمي نوفا", "Anime Nova", "Anime NOVA"],
    url: `${base}/`,
    sameAs: [OFFICIAL_TELEGRAM_URL],
    logo: {
      "@type": "ImageObject",
      url: `${base}/icon-512.png`,
      width: 512,
      height: 512,
    },
  };

  const appNode = {
    "@type": ["SoftwareApplication", "MobileApplication"],
    "@id": `${base}/app#app`,
    name: "تطبيق انمي نوفا — Anime Nova",
    alternateName: [
      "تطبيق انمي نوفا",
      "تطبيق أنمي نوفا",
      "انمي نوفا APK",
      "Anime Nova APK",
      "Anime Nova TV",
      "Anime NOVA",
    ],
    operatingSystem: "Android, Android TV, Google TV, Fire TV",
    softwareRequirements: "Android 7.0+ / Android TV / Google TV / Fire TV",
    applicationCategory: "EntertainmentApplication",
    softwareVersion: APP_VERSION,
    fileSize: "85MB",
    url: `${base}/app`,
    downloadUrl: `${base}/Anime-Nova.apk`,
    installUrl: `${base}/app`,
    publisher: { "@id": `${base}/#organization` },
    image: `${base}/icon-512.png`,
    screenshot: [
      `${base}/app-screens/screen-home.png`,
      `${base}/app-screens/screen-detail.png`,
      `${base}/app-screens/screen-manga.png`,
      `${base}/app-screens/screen-spacetoon.png`,
    ],
    featureList: [
      "مشاهدة وتحميل الأنمي المترجم والمدبلج بجودة FHD 1080p",
      "قسم الدونغهوا (الأنمي الصيني) المترجم بسيرفرات سريعة",
      "مكتبة المانجا والمانهوا الكورية الملونة المترجمة مع القراءة أوفلاين",
      "مسلسلات وأفلام سبيستون والكرتون المدبلج للعربية",
      "دعم كامل لشاشات التلفاز Android TV وكود Downloader 2576388",
    ],
    inLanguage: "ar",
    description: SEO_DEFAULTS.app.description,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };

  const faqNode = {
    "@type": "FAQPage",
    "@id": `${canonical}#faq`,
    mainEntity: OFFICIAL_FAQ_ITEMS.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  };

  if (cleanPath === "/") {
    return {
      "@context": "https://schema.org",
      "@graph": [websiteNode, orgNode, appNode, faqNode],
    };
  }

  if (cleanPath === "/app") {
    return {
      "@context": "https://schema.org",
      "@graph": [
        websiteNode,
        orgNode,
        appNode,
        faqNode,
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "انمي نوفا | Anime Nova", item: `${base}/` },
            { "@type": "ListItem", position: 2, name: "تحميل تطبيق انمي نوفا APK", item: `${base}/app` },
          ],
        },
      ],
    };
  }

  if (/^\/anime\/\d+$/.test(cleanPath)) {
    return {
      "@context": "https://schema.org",
      "@graph": [
        websiteNode,
        {
          "@type": "TVSeries",
          "@id": `${canonical}#series`,
          name: animeName || title,
          description: desc,
          url: canonical,
          image: ogImage,
          inLanguage: "ar",
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "انمي نوفا", item: `${base}/` },
            { "@type": "ListItem", position: 2, name: "تصفح الأنمي", item: `${base}/browse` },
            { "@type": "ListItem", position: 3, name: animeName || title, item: canonical },
          ],
        },
      ],
    };
  }

  return {
    "@context": "https://schema.org",
    "@graph": [
      websiteNode,
      {
        "@type": "CollectionPage",
        "@id": `${canonical}#page`,
        name: title,
        description: desc,
        url: canonical,
        inLanguage: "ar",
        isPartOf: { "@id": `${base}/#website` },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "انمي نوفا", item: `${base}/` },
          { "@type": "ListItem", position: 2, name: title, item: canonical },
        ],
      },
    ],
  };
}
