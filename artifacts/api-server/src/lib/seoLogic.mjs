export const SITE_BASE = "https://anime-nova.top";
export const SITE_DISPLAY_NAME = "انمي نوفا";
export const APP_VERSION = "1.0.15";
export const OFFICIAL_TELEGRAM_URL = "https://t.me/Anime_NOVA_0";
export const FILM_VERSION = "1.1.2";
export const FILM_DOWNLOADER_CODE = "8820433";
export const FILM_OG_IMAGE = `${SITE_BASE}/nova-film-og.jpg`;
export const INDEXNOW_KEY = "animenova2576388indexnowkey2026";

export const SEO_DEFAULTS = {
  home: {
    title: "انمي نوفا | مشاهدة الأنمي والمانجا وسبيستون",
    description:
      "شاهد وحمّل الأنمي المترجم والمدبلج والدونغهوا وسبيستون واقرأ المانجا بجودة FHD بدون إعلانات على موقع وتطبيق انمي نوفا للأندرويد وTV.",
    imageAlt: "شعار وبوستر انمي نوفا Anime Nova الرسمي للأنمي والمانجا",
  },
  app: {
    title: "تحميل تطبيق انمي نوفا APK للأندرويد والتلفاز | انمي نوفا",
    description: `حمّل تطبيق انمي نوفا الرسمي (Anime Nova APK v${APP_VERSION}) للأندرويد وAndroid TV بكود Downloader 2576388 لمشاهدة الأنمي والمانجا وسبيستون مجاناً.`,
    imageAlt: "تحميل تطبيق انمي نوفا Anime Nova APK الرسمي للأندرويد و Android TV",
  },
  film: {
    title: "تحميل تطبيق نوفا فيلم APK للأندرويد و TV | Nova Film",
    description:
      "حمّل تطبيق نوفا فيلم الرسمي (Nova Film APK v1.1.2) للأندرويد وAndroid TV بكود Downloader 8820433 لمشاهدة الأفلام والدراما والأنيميشن بترجمة عربية.",
    imageAlt: "تحميل تطبيق نوفا فيلم Nova Film APK الرسمي للأندرويد و Android TV",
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

export const FILM_FAQ_ITEMS = [
  {
    question: "ما هو تطبيق نوفا فيلم (Nova Film) الرسمي؟",
    answer:
      "نوفا فيلم (Nova Film) تطبيق مستقل للأفلام والمسلسلات والدراما الكورية والتركية والعربية والأنيميشن بترجمة عربية، وله حساب خاص به منفصل عن حساب انمي نوفا.",
  },
  {
    question: "كيف أحمّل تطبيق نوفا فيلم APK للأندرويد؟",
    answer: `حمّل تطبيق نوفا فيلم الرسمي (Nova Film APK v${FILM_VERSION}) مباشرة من الصفحة الرسمية ${SITE_BASE}/film بالضغط على زر التحميل وتثبيت ملف nova-film.apk.`,
  },
  {
    question: "ما هو كود Downloader لتثبيت نوفا فيلم على التلفاز؟",
    answer:
      "لتثبيت نوفا فيلم (Nova Film) على شاشات Android TV وGoogle TV وFire TV، افتح تطبيق Downloader وأدخل الكود الرقمي 8820433 ثم ثبّت التطبيق وافتحه بالريموت.",
  },
  {
    question: "هل حساب نوفا فيلم هو حساب انمي نوفا نفسه؟",
    answer:
      "لا، نوفا فيلم تطبيق مستقل تماماً بحساب وقوائم خاصة به، منفصل عن حساب انمي نوفا، فأنشئ حسابك داخل نوفا فيلم بعد التثبيت.",
  },
];

const INDEXABLE_EXACT = new Set([
  "/",
  "/app",
  "/film",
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
  "/search",
]);

export const ROBOTS_DISALLOW_PATHS = [
  "/api/admin/",
  "/api/auth/",
  "/auth",
  "/admin",
  "/profile",
  "/settings",
  "/library",
  "/history",
  "/tv",
  "/watch",
  "/dubbed/watch",
  "/aw-dubbed/watch",
  "/stardima/watch",
  "/stardima/servers",
  "/comments",
  "/subscription",
  "/stats",
  "/download",
  "/search?",
];

export function buildRobotsTxt(base = SITE_BASE) {
  return [
    "User-agent: *",
    "Allow: /",
    ...ROBOTS_DISALLOW_PATHS.map((p) => `Disallow: ${p}`),
    "",
    `Sitemap: ${base}/sitemap.xml`,
    "",
  ].join("\n");
}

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
      `${base}/film`,
      `${base}/browse`,
      `${base}/manga`,
      `${base}/dubbed`,
      `${base}/spacetoon`,
      `${base}/cartoon`,
      `${base}/animation`,
      `${base}/latest`,
      `${base}/updates`,
      `${base}/schedule`,
      `${base}/seasons`,
      `${base}/upcoming`,
    ],
  };
}

const FEATURED_ANIME_LINKS = [
  { href: "/anime/21", label: "مشاهدة أنمي ون بيس (One Piece) مترجم" },
  { href: "/anime/151807", label: "مشاهدة أنمي سولو ليفلينغ (Solo Leveling) مترجم" },
  { href: "/anime/16498", label: "مشاهدة أنمي هجوم العمالقة (Attack on Titan) مترجم" },
  { href: "/anime/101922", label: "مشاهدة أنمي قاتل الشياطين (Demon Slayer) مترجم" },
  { href: "/anime/113415", label: "مشاهدة أنمي جوجوتسو كايسن (Jujutsu Kaisen) مترجم" },
  { href: "/anime/11061", label: "مشاهدة أنمي القناص هانتر × هانتر (Hunter x Hunter) مترجم" },
];

export const CATEGORY_SEO_PAGES = {
  "/browse": {
    canonicalPath: "/browse",
    title: "تصفح مكتبة الأنمي المترجم | انمي نوفا",
    description:
      "تصفح آلاف مسلسلات وأفلام الأنمي المترجمة بالعربية على انمي نوفا مع فلترة حسب التصنيف والسنة والحالة والتقييم العالمي بجودة FHD مجاناً.",
    heading: "تصفح مكتبة الأنمي المترجم بالكامل على انمي نوفا",
    lead: "اكتشف أكبر مكتبة عربية منظمة لمسلسلات وأفلام الأنمي المترجمة بالعربية والأوفا (OVA) والأونا (ONA) مع تصنيف دقيق حسب النوع والسنة والتقييم العالمي وحالة العرض.",
    subheading: "تصنيفات الأنمي المتوفرة للفلترة السريعة",
    bullets: [
      "أنمي الأكشن والمغامرة والقتال والشونين مثل ون بيس وناروتو وهجوم العمالقة وجوجوتسو كايسن.",
      "أنمي الفانتازيا والإيسيكاي والخيال العلمي مع خيارات فرز حسب الأكثر شعبية أو الأعلى تقييماً أو الأحدث إصداراً.",
      "أنمي الدراما والغموض والنفسي والرومانسي والحياة اليومية والرياضة بترجمة عربية احترافية واضحة.",
      "دعم كامل للمشاهدة المباشرة بجودات متعددة حتى 1080p FHD والتحميل أوفلاين عبر تطبيق انمي نوفا للأندرويد والتلفاز الذكي.",
    ],
    extraParagraph:
      "يتم تحديث دليل تصفح الأنمي يومياً فور صدور الأعمال الموسمية الجديدة، ويمكنك الانتقال مباشرة من أي عمل إلى صفحة التفاصيل والحلقات والتقييمات وقائمة المشاهدة الخاصة بك.",
    featuredLinks: FEATURED_ANIME_LINKS,
  },
  "/manga": {
    canonicalPath: "/manga",
    title: "مكتبة المانجا والمانهوا المترجمة | انمي نوفا",
    description:
      "اقرأ وحمّل أشهر أعمال المانجا اليابانية والمانهوا الكورية الملونة والمانها الصينية مترجمة للعربية مجاناً بجودة فائقة عبر انمي نوفا.",
    heading: "مكتبة المانجا اليابانية والمانهوا الكورية المترجمة للعربية",
    lead: "استمتع بتصفح وقراءة آلاف فصول المانجا اليابانية والمانهوا الكورية الملونة والمانها الصينية مترجمة بالعربية بوضوح عالٍ وبدون إعلانات مزعجة عبر منصة وتطبيق انمي نوفا.",
    subheading: "مميزات قارئ المانجا والمانهوا في انمي نوفا",
    bullets: [
      "أقسام مخصصة للمانجا اليابانية والمانهوا الكورية الملونة والأعمال المستمرة والأعمال المكتملة.",
      "قارئ عمودي ذكي مصمم خصيصاً لصفحات الويبتون والمانهوا الطويلة مع حفظ تلقائي لآخر فصل وصفحة وصلت إليها.",
      "تحديث فوري لأحدث الفصول المترجمة يومياً مع إمكانية البحث السريع بالعربية أو الإنجليزية.",
      "إمكانية تنزيل الفصول للقراءة بدون إنترنت (أوفلاين) ومزامنة قائمتك ولوحة متصدري القراءة داخل تطبيق انمي نوفا.",
    ],
    extraParagraph:
      "سواء كنت تتابع سلاسل الشونين الشهيرة أو مانهوا الإيسيكاي والفانتازيا الملونة، تجمع لك مكتبة المانجا في انمي نوفا تجربة قراءة سلسة وسريعة على الهاتف والمتصفح.",
    featuredLinks: [
      { href: "/browse", label: "تصفح مكتبة الأنمي المترجم" },
      { href: "/latest", label: "أحدث حلقات الأنمي المضافة اليوم" },
      { href: "/app", label: `تحميل تطبيق انمي نوفا لقراءة المانجا أوفلاين (APK v${APP_VERSION})` },
    ],
  },
  "/dubbed": {
    canonicalPath: "/dubbed",
    title: "مكتبة الأنمي والكرتون المدبلج | انمي نوفا",
    description:
      "شاهد وحمّل أشهر مسلسلات وأفلام الأنمي والكرتون والأنيميشن المدبلجة للعربية وأعمال سبيستون الكلاسيكية والحديثة مجاناً عبر انمي نوفا.",
    heading: "مكتبة الأنمي والكرتون والأنيميشن المدبلج للعربية",
    lead: "تجمع مكتبة المدبلج في انمي نوفا بين مسلسلات وأفلام الأنمي المدبلجة للعربية، وأعمال سبيستون الخالدة، وأحدث أفلام الأنيميشن والكرتون العائلي بجودة عالية وسيرفرات سريعة.",
    subheading: "أقسام المكتبة المدبلجة في انمي نوفا",
    bullets: [
      "أفلام ومسلسلات الأنيميشن العالمية المدبلجة بالعربية الفصحى والمصرية مع ترتيب كامل للمواسم والحلقات.",
      "مكتبة مسلسلات وأفلام سبيستون الكلاسيكية والحديثة بجودة واضحة وصوت نقي.",
      "قسم الكرتون المدبلج والمترجم الذي يضم أشهر أعمال الطفولة والأعمال العائلية الجديدة.",
      "تجربة مشاهدة موحّدة بدون إعلانات منبثقة مع دعم التحميل المباشر وشاشات Android TV عبر كود Downloader 2576388.",
    ],
    extraParagraph:
      "يمكنك التبديل بسهولة بين أقسام الأنيميشن وسبيستون والكرتون المدبلج، أو استخدام البحث الفوري للوصول إلى أي عمل مدبلج ومشاهدة جميع مواسمه وحلقاته بضغطة واحدة.",
    featuredLinks: [
      { href: "/spacetoon", label: "قسم مسلسلات وأفلام سبيستون المدبلجة" },
      { href: "/cartoon", label: "قسم الكرتون المدبلج والمترجم" },
      { href: "/animation", label: "قسم أفلام ومسلسلات الأنيميشن المدبلج" },
      { href: "/app", label: "تحميل تطبيق انمي نوفا للأندرويد والتلفاز" },
    ],
  },
  "/aw-dubbed": {
    canonicalPath: "/dubbed",
    title: "مكتبة الأنمي والكرتون المدبلج | انمي نوفا",
    description:
      "شاهد وحمّل أشهر مسلسلات وأفلام الأنمي والكرتون والأنيميشن المدبلجة للعربية وأعمال سبيستون الكلاسيكية والحديثة مجاناً عبر انمي نوفا.",
    heading: "مكتبة الأنمي والكرتون والأنيميشن المدبلج للعربية",
    lead: "استعرض مكتبة الأعمال المدبلجة للعربية على انمي نوفا بما يشمل أفلام الأنيميشن ومسلسلات سبيستون والكرتون العائلي بجميع المواسم والحلقات مجاناً.",
    subheading: "استكشف أقسام المدبلج المتخصصة",
    bullets: [
      "تغطية شاملة لأشهر أعمال الأنيميشن العالمية المدبلجة للعربية بجودة HD و FHD.",
      "أرشيف منظم لمسلسلات سبيستون وأفلامها الكلاسيكية والحديثة.",
      "فهرسة واضحة للمواسم والحلقات مع إمكانية المتابعة الفورية على الهاتف والتلفاز الذكي.",
    ],
    extraParagraph:
      "للوصول السريع لكل قسم على حدة، تصفح الصفحات المخصصة لسبيستون والكرتون والأنيميشن أو حمّل تطبيق انمي نوفا الرسمي.",
    featuredLinks: [
      { href: "/dubbed", label: "المكتبة المدبلجة الشاملة" },
      { href: "/spacetoon", label: "مسلسلات وأفلام سبيستون المدبلجة" },
      { href: "/cartoon", label: "كرتون مدبلج ومترجم" },
      { href: "/animation", label: "أفلام ومسلسلات الأنيميشن" },
    ],
  },
  "/spacetoon": {
    canonicalPath: "/spacetoon",
    title: "مسلسلات وأفلام سبيستون المدبلجة | انمي نوفا",
    description:
      "شاهد وحمّل أجمل مسلسلات وأفلام سبيستون الكلاسيكية والحديثة المدبلجة للعربية بجودة عالية وبدون إعلانات عبر موقع وتطبيق انمي نوفا.",
    heading: "مسلسلات وأفلام سبيستون الكلاسيكية والحديثة المدبلجة",
    lead: "استعد أجمل ذكريات الطفولة وشاهد أشهر مسلسلات وأفلام سبيستون المدبلجة للعربية بأصوات مركز الزهرة الأصلية بجودة عالية ومجاناً عبر انمي نوفا.",
    subheading: "ماذا يضم قسم سبيستون في انمي نوفا؟",
    bullets: [
      "أرشيف متكامل لمسلسلات سبيستون الكلاسيكية الخالدة مثل المحقق كونان والقناص ودراغون بول وأبطال الديجيتال وبي بليد والكابتن ماجد.",
      "ترتيب دقيق للأجزاء والمواسم والأفلام السينمائية المدبلجة مع البحث الفوري بالاسم العربي.",
      "جودة عرض عالية وصوت عربي نقي مع سيرفرات بث سريعة ومستقرة على جميع الأجهزة.",
      "متاح للمشاهدة المباشرة والتحميل أوفلاين عبر تطبيق انمي نوفا للهاتف وشاشات Android TV.",
    ],
    extraParagraph:
      "يتم إضافة وتحديث حلقات وأفلام سبيستون باستمرار لتجد أعمالك المفضلة مرتبة وجاهزة للمشاهدة العائلية في أي وقت وبدون إعلانات منبثقة.",
    featuredLinks: [
      { href: "/dubbed", label: "المكتبة المدبلجة الكاملة" },
      { href: "/cartoon", label: "قسم الكرتون المدبلج والمترجم" },
      { href: "/animation", label: "أفلام ومسلسلات الأنيميشن" },
      { href: "/app", label: "تحميل تطبيق انمي نوفا للأندرويد والتلفاز" },
    ],
  },
  "/cartoon": {
    canonicalPath: "/cartoon",
    title: "كرتون مدبلج ومترجم بالعربية | انمي نوفا",
    description:
      "مشاهدة وتحميل مسلسلات وأفلام الكرتون المدبلجة والمترجمة للعربية لجميع الأعمار بجودة عالية وسيرفرات سريعة بدون إعلانات عبر انمي نوفا.",
    heading: "مسلسلات وأفلام الكرتون المدبلج والمترجم بالعربية",
    lead: "استمتع بمكتبة واسعة من مسلسلات وأفلام الكرتون المدبلجة للعربية والمترجمة، تضم الأعمال العائلية الشهيرة والكلاسيكيات وأحدث إصدارات الكرتون بجودة عالية مجاناً.",
    subheading: "مميزات قسم الكرتون في انمي نوفا",
    bullets: [
      "تشكيلة ضخمة من مسلسلات الكرتون الشهيرة بجميع مواسمها وحلقاتها الكاملة باللغة العربية.",
      "فرز سهل حسب الأحدث أو الأقدم مع بحث فوري للوصول لأي مسلسل أو فيلم كرتون في ثوانٍ.",
      "دعم كامل لعرض تفاصيل العمل وتقييمه وقائمة الحلقات المتسلسلة بسلاسة.",
      "تجربة آمنة ومجانية بدون إعلانات مزعجة مع إمكانية المشاهدة على التلفاز الذكي عبر تطبيق انمي نوفا.",
    ],
    extraParagraph:
      "يجمع قسم الكرتون بين الأعمال المحبوبة للأطفال والعائلة وأحدث المسلسلات المدبلجة لتستمتع بمشاهدة متواصلة عالية الجودة عبر الويب والتطبيق.",
    featuredLinks: [
      { href: "/spacetoon", label: "مسلسلات وأفلام سبيستون المدبلجة" },
      { href: "/animation", label: "أفلام ومسلسلات الأنيميشن المدبلج" },
      { href: "/dubbed", label: "كل الأعمال المدبلجة على انمي نوفا" },
      { href: "/browse", label: "مكتبة الأنمي المترجم" },
    ],
  },
  "/animation": {
    canonicalPath: "/animation",
    title: "أفلام ومسلسلات الأنيميشن المدبلجة | انمي نوفا",
    description:
      "شاهد وحمّل أحدث أفلام ومسلسلات الأنيميشن العالمية مدبلجة للعربية ومترجمة بجودة FHD 1080p مجاناً وبدون إعلانات عبر انمي نوفا.",
    heading: "أفلام ومسلسلات الأنيميشن العالمية المدبلجة والمترجمة",
    lead: "تصفح مكتبة أفلام ومسلسلات الأنيميشن العالمية المختارة بعناية بدبلجة عربية احترافية وترجمة واضحة بجودة عالية FHD 1080p على موقع وتطبيق انمي نوفا.",
    subheading: "أبرز ما يميز قسم الأنيميشن في انمي نوفا",
    bullets: [
      "أحدث أفلام الأنيميشن العائلية وأفلام الاستوديوهات العالمية مدبلجة للعربية ومترجمة بأعلى دقة.",
      "تنظيم واضح للأجزاء والسلاسل السينمائية والمواسم مع عرض سنة الإصدار والملخص العربي.",
      "خيارات متعددة للفرز والبحث السريع بالعربية والإنجليزية للوصول المباشر لأي فيلم أو مسلسل.",
      "مشاهدة سلسة بدون تقطيع وتحميل مباشر عبر تطبيق انمي نوفا للهواتف وشاشات Android TV.",
    ],
    extraParagraph:
      "تتوسع مكتبة الأنيميشن أسبوعياً بإضافة أحدث الإصدارات العالمية والأعمال الكلاسيكية المحبوبة بجودة صوت وصورة ممتازة لجميع أفراد العائلة.",
    featuredLinks: [
      { href: "/cartoon", label: "مسلسلات وأفلام الكرتون المدبلج" },
      { href: "/spacetoon", label: "مسلسلات وأفلام سبيستون المدبلجة" },
      { href: "/dubbed", label: "مكتبة المدبلج الشاملة" },
      { href: "/app", label: "تحميل تطبيق انمي نوفا الرسمي" },
    ],
  },
  "/latest": {
    canonicalPath: "/latest",
    title: "أحدث حلقات الأنمي المضافة اليوم | انمي نوفا",
    description:
      "تابع أحدث حلقات الأنمي المترجمة والمدبلجة فور صدورها يومياً بجودة FHD 1080p مع تحديث مستمر على مدار الساعة عبر انمي نوفا.",
    heading: "أحدث حلقات الأنمي المترجمة المضافة اليوم",
    lead: "ابقَ على اطلاع لحظي بجميع حلقات الأنمي الموسمية الجديدة فور ترجمتها ورفعها على انمي نوفا بجودة عالية وسيرفرات متعددة وبدون إعلانات.",
    subheading: "متابعة فورية لحلقات الموسم الجديد",
    bullets: [
      "تحديث تلقائي مستمر لأحدث الحلقات الصادرة اليوم والأسبوع الحالي مع إظهار رقم الحلقة والتقييم.",
      "فلترة سريعة بين جميع الحلقات أو حلقات اليوم أو الأعمال الأعلى تقييماً في الموسم.",
      "انتقال مباشر إلى صفحة الأنمي ومشغل الحلقات بسيرفرات متعددة وسريعة.",
      "إشعارات فورية في تطبيق انمي نوفا عند صدور حلقات الأنميات المفضلة لديك.",
    ],
    extraParagraph:
      "سواء كنت تتابع حلقات ون بيس الأسبوعية أو أحدث أنميات الموسم الجاري، تتيح لك صفحة أحدث الحلقات الوصول الفوري لكل حلقة جديدة بمجرد توفرها.",
    featuredLinks: [
      { href: "/schedule", label: "جدول مواعيد عرض حلقات الأنمي الأسبوعي" },
      { href: "/seasons", label: "تصفح أنميات المواسم الحالية والسابقة" },
      { href: "/upcoming", label: "الأنميات القادمة والأكثر ترقباً" },
      ...FEATURED_ANIME_LINKS.slice(0, 3),
    ],
  },
  "/updates": {
    canonicalPath: "/updates",
    title: "سجل تحديثات وإصدارات التطبيق والموقع | انمي نوفا",
    description:
      "تعرّف على أحدث إصدارات وتحديثات تطبيق وموقع انمي نوفا (Anime Nova APK)، المميزات الجديدة، إصلاحات السيرفرات، وسجل التطويرات الرسمية.",
    heading: "سجل تحديثات وإصدارات منصة وتطبيق انمي نوفا (Anime Nova)",
    lead: "تابع جميع التحديثات الرسمية لموقع وتطبيق انمي نوفا للأندرويد وشاشات Android TV، بما يشمل المميزات الجديدة وتحسينات السرعة وإضافات الأقسام وسجل الإصدارات.",
    subheading: "أبرز التطويرات في أحدث إصدارات انمي نوفا",
    bullets: [
      `الإصدار الرسمي v${APP_VERSION} للهاتف والتلفاز الذكي (كود Downloader: 2576388) مع تحسينات كبيرة في سرعة التشغيل واستقرار السيرفرات.`,
      "تطوير قسم الكرتون والأنيميشن وسبيستون بواجهة تفاصيل وحلقات وسيرفرات موحّدة وتجربة استخدام سلسة.",
      "إضافة لوحة المتصدرين للأنمي والمانجا والمانهوا مع حساب دقيق لإنجازات المشاهدة والقراءة.",
      "تحديثات مستمرة لقسم الدونغهوا وقارئ المانجا والمانهوا أوفلاين وتحسين دعم الريموت لشاشات التلفاز الذكي.",
    ],
    extraParagraph:
      "نحرص في انمي نوفا على نشر كل تحسين جديد بشفافية وإتاحة التحديثات الهوائية السريعة (OTA) وروابط التحميل الرسمية مباشرة من صفحة التطبيق.",
    featuredLinks: [
      { href: "/app", label: `تحميل أحدث نسخة من تطبيق انمي نوفا (APK v${APP_VERSION})` },
      { href: "/latest", label: "أحدث حلقات الأنمي المضافة اليوم" },
      { href: "/browse", label: "تصفح مكتبة الأنمي المترجم" },
      { href: "/manga", label: "مكتبة المانجا والمانهوا المترجمة" },
    ],
  },
  "/schedule": {
    canonicalPath: "/schedule",
    title: "جدول مواعيد عرض حلقات الأنمي الأسبوعي | انمي نوفا",
    description:
      "تعرّف على جدول مواعيد عرض حلقات الأنمي الموسمية الجديدة طوال أيام الأسبوع بتوقيتك المحلي مع عدّاد تنازلي دقيق عبر انمي نوفا.",
    heading: "جدول مواعيد عرض حلقات الأنمي الأسبوعي بتوقيتك المحلي",
    lead: "خطط لمتابعة أنمياتك المفضلة مع جدول البث الأسبوعي المحدّث تلقائياً لجميع حلقات الموسم الجاري من الأحد إلى السبت مع عدّاد تنازلي لموعد كل حلقة.",
    subheading: "مميزات جدول الأنمي في انمي نوفا",
    bullets: [
      "عرض مرتب لأيام الأسبوع السبعة مع تحويل تلقائي لأوقات عرض الحلقات حسب منطقتك الزمنية.",
      "عدّاد تنازلي مباشر يوضح الوقت المتبقي لصدور الحلقة القادمة لكل أنمي مستمر.",
      "إظهار رقم الحلقة القادمة وتقييم الأنمي وتصنيفه مع رابط مباشر لصفحة العمل.",
      "مزامنة مستمرة مع قاعدة بيانات المواسم لتغطية جميع المسلسلات المستمرة أسبوعياً.",
    ],
    extraParagraph:
      "لا تفوّت أي حلقة جديدة هذا الأسبوع؛ راجع جدول البث اليومي أو انتقل إلى صفحة أحدث الحلقات لمتابعة الحلقات التي صدرت بالفعل.",
    featuredLinks: [
      { href: "/latest", label: "أحدث حلقات الأنمي المضافة اليوم" },
      { href: "/seasons", label: "دليل مواسم الأنمي الحالية والسابقة" },
      { href: "/upcoming", label: "أعمال الأنمي القادمة قريباً" },
      ...FEATURED_ANIME_LINKS.slice(0, 3),
    ],
  },
  "/seasons": {
    canonicalPath: "/seasons",
    title: "مواسم الأنمي — الشتاء والربيع والصيف والخريف | انمي نوفا",
    description:
      "استكشف أرشيف مواسم الأنمي الكامل على انمي نوفا: الموسم الحالي، الموسم القادم، والمواسم السابقة للشتاء والربيع والصيف والخريف.",
    heading: "دليل مواسم الأنمي الكامل (الموسم الحالي والقادم والسابقة)",
    lead: "تصفح جميع أعمال الأنمي المصنفة حسب الموسم والسنة (شتاء، ربيع، صيف، خريف) لاكتشاف أقوى مسلسلات وأفلام الموسم الحالي ومراجعة أفضل أعمال المواسم السابقة.",
    subheading: "كيف تستفيد من دليل المواسم في انمي نوفا؟",
    bullets: [
      "التنقل السريع بين أنميات الموسم الحالي والموسم القادم والموسم السابق وأرشيف السنوات الماضية.",
      "مقارنة الأعمال حسب الشعبية والتقييم وعدد الحلقات والاستوديو والنوع.",
      "البحث داخل أي موسم للوصول السريع إلى الأنميات الجديدة والمواسم التكميلية.",
    ],
    extraParagraph:
      "يساعدك أرشيف المواسم في انمي نوفا على اكتشاف جواهر الأنمي التي قد تفوتك ومتابعة أقوى إصدارات كل موسم بترجمة عربية كاملة.",
    featuredLinks: [
      { href: "/schedule", label: "جدول مواعيد عرض الأنمي الأسبوعي" },
      { href: "/upcoming", label: "الأنميات القادمة والأكثر ترقباً" },
      { href: "/browse", label: "تصفح مكتبة الأنمي الكاملة" },
    ],
  },
  "/upcoming": {
    canonicalPath: "/upcoming",
    title: "أنميات قادمة قريباً والأكثر ترقباً | انمي نوفا",
    description:
      "اكتشف قائمة مسلسلات وأفلام الأنمي القادمة قريباً والأكثر ترقباً للمواسم المقبلة مع مواعيد الإصدار والتصنيفات على انمي نوفا.",
    heading: "قائمة الأنميات القادمة قريباً والأكثر ترقباً",
    lead: "تعرّف مسبقاً على أحدث مسلسلات وأفلام الأنمي والأوفا المعلن عنها للمواسم القادمة، مرتّبة حسب الأكثر ترقباً وشعبية بين محبي الأنمي حول العالم.",
    subheading: "أقسام الأعمال القادمة في انمي نوفا",
    bullets: [
      "قائمة الأعمال الأكثر ترقباً من المسلسلات الجديدة والمواسم التكميلية المرتقبة.",
      "فلترة مخصصة بين المسلسلات التلفزيونية القادمة وأفلام الأنمي السينمائية وأعمال الأوفا والأونا.",
      "عرض موسم وسنة الإصدار المتوقعة مع إمكانية إضافة العمل لقائمة التخطيط لمشاهدته فور صدوره.",
      "متابعة مستمرة لإعلانات الاستوديوهات اليابانية ومواعيد طرح المواسم الجديدة والأعمال الأصلية المنتظرة.",
    ],
    extraParagraph:
      "يتم تحديث قائمة الأنميات القادمة تلقائياً مع كل إعلان رسمي جديد لتبقى دائماً على علم بأقوى الإصدارات المنتظرة.",
    featuredLinks: [
      { href: "/seasons", label: "مواسم الأنمي الحالية والسابقة" },
      { href: "/schedule", label: "جدول عرض الحلقات الأسبوعي" },
      { href: "/latest", label: "أحدث الحلقات المضافة اليوم" },
    ],
  },
  "/search": {
    canonicalPath: "/search",
    title: "البحث في مكتبة الأنمي والمانجا والمدبلج | انمي نوفا",
    description:
      "ابحث بالعربية أو الإنجليزية عن أي أنمي مترجم أو مدبلج أو فيلم أو مانجا في مكتبة انمي نوفا، مع دعم البحث المتقدم والبحث بالصورة.",
    heading: "البحث الذكي في مكتبة انمي نوفا للأنمي والمانجا",
    lead: "اعثر فوراً على أي أنمي أو فيلم أو مسلسل مدبلج بالبحث بالاسم العربي أو الإنجليزي أو الياباني، مع فلاتر متقدمة حسب النوع والحالة والتصنيف وميزة البحث باللقطة.",
    subheading: "إمكانيات البحث في منصة انمي نوفا",
    bullets: [
      "دعم كامل للبحث بالعربية والإنجليزية والأسماء الشائعة للأنميات مثل ون بيس وهجوم العمالقة وناروتو والقناص.",
      "فلاتر دقيقة حسب الصيغة (مسلسل، فيلم، OVA، ONA) وحالة العرض والتصنيف العمري والنوع.",
      "ميزة التعرف على الأنمي من خلال رفع صورة أو لقطة من الحلقة للوصول المباشر لاسم العمل ورقم الحلقة.",
      "نتائج فورية مرتبطة بصفحات التفاصيل والحلقات والسيرفرات المترجمة والمدبلجة.",
    ],
    extraParagraph:
      "جرّب البحث الآن أو اختر أحد أشهر أعمال الأنمي أدناه للانتقال المباشر إلى صفحتها ومشاهدة جميع حلقاتها مجاناً.",
    featuredLinks: FEATURED_ANIME_LINKS,
  },
};

export function getCategorySeoPage(cleanPath, base = SITE_BASE) {
  const norm = normalizeSeoPath(cleanPath);
  const cfg = CATEGORY_SEO_PAGES[norm];
  if (!cfg) return null;
  const canonicalUrl = buildCanonicalUrl(cfg.canonicalPath || norm, base);
  return {
    ...cfg,
    canonicalUrl,
  };
}

/**
 * Classifies any SPA request path for SEO HTTP status and robots meta.
 * Prevents Soft-404s by returning status 404 + noindex on unknown routes,
 * and prevents index bloat on private/player routes.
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
  // Dynamic indexable content pages (anime & manga/manhwa detail pages)
  if (/^\/anime\/\d+$/.test(cleanPath) || /^\/manga\/[^/]+$/.test(cleanPath)) {
    return {
      kind: "indexable",
      status: 200,
      robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
      cleanPath,
    };
  }
  // Dynamic dubbed scraper-backed pages & episode subviews: allow crawling to read noindex, follow
  // while concentrating search indexing on canonical /anime/:id, /manga/:id & main library pages
  if (
    /^\/dubbed\/[^/]+$/.test(cleanPath) ||
    /^\/aw-dubbed\/[^/]+$/.test(cleanPath) ||
    /^\/dubbed-anime(?:\/episodes)?\/[^/]+$/.test(cleanPath) ||
    /^\/stardima\/title\/[^/]+$/.test(cleanPath) ||
    /^\/episodes\/\d+$/.test(cleanPath)
  ) {
    return { kind: "noindex_ok", status: 200, robots: "noindex, follow", cleanPath };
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
  animeGenres = [],
  animeEpisodes = null,
  animeYear = null,
  mangaName = "",
}) {
  const category = getCategorySeoPage(cleanPath, base);
  const canonical = category ? category.canonicalUrl : buildCanonicalUrl(cleanPath, base);
  const websiteNode = {
    "@type": "WebSite",
    "@id": `${base}/#website`,
    name: SITE_DISPLAY_NAME,
    alternateName: ["Anime Nova", "أنمي نوفا", "anime-nova.top"],
    url: `${base}/`,
    inLanguage: "ar",
    publisher: { "@id": `${base}/#organization` },
    description: SEO_DEFAULTS.home.description,
  };

  const orgNode = {
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name: SITE_DISPLAY_NAME,
    alternateName: ["Anime Nova", "أنمي نوفا"],
    url: `${base}/`,
    sameAs: [OFFICIAL_TELEGRAM_URL],
    image: [`${base}/og-square.jpg`, `${base}/opengraph.jpg`],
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
    alternateName: ["انمي نوفا", "Anime Nova"],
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
    const homePageNode = {
      "@type": "WebPage",
      "@id": `${base}/#webpage`,
      url: `${base}/`,
      name: title,
      description: desc,
      inLanguage: "ar",
      isPartOf: { "@id": `${base}/#website` },
      about: { "@id": `${base}/#organization` },
      thumbnailUrl: `${base}/og-square.jpg`,
      image: [`${base}/og-square.jpg`, `${base}/opengraph.jpg`],
      primaryImageOfPage: {
        "@type": "ImageObject",
        "@id": `${base}/#primaryimage`,
        url: `${base}/og-square.jpg`,
        contentUrl: `${base}/og-square.jpg`,
        width: 1024,
        height: 1024,
        caption: SEO_DEFAULTS.home.imageAlt,
      },
    };
    return {
      "@context": "https://schema.org",
      "@graph": [websiteNode, orgNode, homePageNode, appNode, faqNode],
    };
  }

  if (cleanPath === "/app") {
    return {
      "@context": "https://schema.org",
      "@graph": [
        orgNode,
        appNode,
        faqNode,
        {
          "@type": "WebPage",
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
            { "@type": "ListItem", position: 1, name: SITE_DISPLAY_NAME, item: `${base}/` },
            { "@type": "ListItem", position: 2, name: "تحميل تطبيق انمي نوفا APK", item: `${base}/app` },
          ],
        },
      ],
    };
  }


  if (cleanPath === "/film") {
    const filmAppNode = {
      "@type": ["SoftwareApplication", "MobileApplication"],
      "@id": `${base}/film#app`,
      name: "تطبيق نوفا فيلم — Nova Film",
      alternateName: ["نوفا فيلم", "Nova Film"],
      operatingSystem: "Android, Android TV, Google TV, Fire TV",
      applicationCategory: "EntertainmentApplication",
      softwareVersion: FILM_VERSION,
      url: `${base}/film`,
      downloadUrl: `${base}/nova-film.apk`,
      installUrl: `${base}/film`,
      image: `${base}/nova-film-icon.png`,
      featureList: [
        "أفلام عالمية بجودات متعددة وترجمة عربية",
        "دراما كورية وتركية وعربية مترجمة",
        "أفلام ومسلسلات أنيميشن للعائلة",
        "تنزيل للمشاهدة دون اتصال وقوائم خاصة ومتابعة من حيث توقفت",
        `دعم شاشات Android TV وكود Downloader ${FILM_DOWNLOADER_CODE}`,
      ],
      inLanguage: "ar",
      description: SEO_DEFAULTS.film.description,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    };
    const filmFaqNode = {
      "@type": "FAQPage",
      "@id": `${canonical}#faq`,
      mainEntity: FILM_FAQ_ITEMS.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      })),
    };
    return {
      "@context": "https://schema.org",
      "@graph": [
        filmAppNode,
        filmFaqNode,
        {
          "@type": "WebPage",
          "@id": `${canonical}#page`,
          name: title,
          description: desc,
          url: canonical,
          inLanguage: "ar",
          primaryImageOfPage: { "@type": "ImageObject", url: ogImage, width: 1200, height: 630, caption: SEO_DEFAULTS.film.imageAlt },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: SITE_DISPLAY_NAME, item: `${base}/` },
            { "@type": "ListItem", position: 2, name: "تحميل تطبيق نوفا فيلم APK", item: `${base}/film` },
          ],
        },
      ],
    };
  }

  if (/^\/anime\/\d+$/.test(cleanPath)) {
    const seriesNode = {
      "@type": "TVSeries",
      "@id": `${canonical}#series`,
      name: animeName || title,
      description: desc,
      url: canonical,
      image: ogImage,
      inLanguage: "ar",
      ...(Array.isArray(animeGenres) && animeGenres.length > 0 ? { genre: animeGenres } : {}),
      ...(Number.isInteger(animeEpisodes) && animeEpisodes > 0 ? { numberOfEpisodes: animeEpisodes } : {}),
      ...(Number.isInteger(animeYear) && animeYear > 1950 ? { datePublished: String(animeYear) } : {}),
    };
    return {
      "@context": "https://schema.org",
      "@graph": [
        seriesNode,
        {
          "@type": "WebPage",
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
            { "@type": "ListItem", position: 1, name: SITE_DISPLAY_NAME, item: `${base}/` },
            { "@type": "ListItem", position: 2, name: "تصفح الأنمي", item: `${base}/browse` },
            { "@type": "ListItem", position: 3, name: animeName || title, item: canonical },
          ],
        },
      ],
    };
  }

  if (/^\/manga\/[^/]+$/.test(cleanPath)) {
    const workName = mangaName || title;
    return {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "ComicSeries",
          "@id": `${canonical}#manga`,
          name: workName,
          description: desc,
          url: canonical,
          image: ogImage,
          inLanguage: "ar",
        },
        {
          "@type": "WebPage",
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
            { "@type": "ListItem", position: 1, name: SITE_DISPLAY_NAME, item: `${base}/` },
            { "@type": "ListItem", position: 2, name: "مكتبة المانجا والمانهوا", item: `${base}/manga` },
            { "@type": "ListItem", position: 3, name: workName, item: canonical },
          ],
        },
      ],
    };
  }

  return {
    "@context": "https://schema.org",
    "@graph": [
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
          { "@type": "ListItem", position: 1, name: SITE_DISPLAY_NAME, item: `${base}/` },
          { "@type": "ListItem", position: 2, name: title, item: canonical },
        ],
      },
    ],
  };
}
