import SEO from "@/components/SEO";
import React, { useState, useEffect } from "react";
import {
  Download,
  Tv,
  Smartphone,
  BookOpen,
  Play,
  Copy,
  Check,
  Sparkles,
  QrCode,
  Bell,
  WifiOff,
  Film,
  ExternalLink,
  Sun,
  Moon,
  FastForward,
  CheckCircle2,
  Compass,
  Layers,
  ShieldCheck,
  X,
  ZoomIn,
  Globe,
} from "lucide-react";

const APP_VERSION = "1.0.10";
const MOBILE_APK_URL = `/Anime-Nova.apk?v=${APP_VERSION}`;
const TV_APK_URL = `/nova.apk?v=${APP_VERSION}`;
const DOWNLOADER_CODE = "2576388";
const DOWNLOADER_URL = "https://aftv.news/2576388";

type ScreenCategory = "all" | "anime" | "manga" | "dubbed";

interface AppScreenItem {
  id: string;
  title: string;
  subtitle: string;
  category: ScreenCategory;
  tag: string;
  tagColor: string;
  image: string;
}

const REAL_SCREENSHOTS: AppScreenItem[] = [
  {
    id: "home",
    title: "الصفحة الرئيسية الذكية",
    subtitle: "بانر مختارات الموسم (ون بنش مان)، قسم متابعة المشاهدة مع نسبة التقدم، وأحدث الحلقات المضافة فور صدورها",
    category: "anime",
    tag: "واجهة الأنمي",
    tagColor: "#06b6d4",
    image: "/app-screens/screen-home.png?v=2",
  },
  {
    id: "detail",
    title: "صفحة تفاصيل الأنمي الشاملة",
    subtitle: "هجوم العمالقة الموسم 4، القصة مترجمة بالعربية، التقييم والترتيب العالمي (MAL #37)، الحلقات والتعليقات",
    category: "anime",
    tag: "تفاصيل العمل",
    tagColor: "#0284c7",
    image: "/app-screens/screen-detail.png?v=2",
  },
  {
    id: "donghua",
    title: "قسم الدونغهوا الجديد (الأنمي الصيني)",
    subtitle: "أقوى أعمال الدونغهوا الصينية (To Be Hero X، Link Click، Lord of Mysteries، The King's Avatar) بسيرفرات مباشرة مخصصة (DX 1 / DX 2 / DX 3) وترجمة عربية واضحة",
    category: "anime",
    tag: "قسم الدونغهوا · جديد",
    tagColor: "#a855f7",
    image: "/app-screens/screen-donghua.jpg?v=3",
  },
  {
    id: "browse",
    title: "المكتبة والتصفح والفلترة",
    subtitle: "تصفح الأنمي والدونغهوا حسب التصنيفات المصورة والترتيب الثلاثي للعناوين (إنجليزي، عربي، أصلي) مع فلترة متقدمة",
    category: "anime",
    tag: "تصفح متقدم",
    tagColor: "#7c3aed",
    image: "/app-screens/screen-browse.png?v=2",
  },
  {
    id: "manga",
    title: "مكتبة المانجا المترجمة",
    subtitle: "أشهر أعمال المانجا اليابانية (ون بيس، الارتقاء المنفرد، هنتر إكس هنتر، بيرسيرك، البرسيم الأسود) بفصول كاملة",
    category: "manga",
    tag: "المانجا اليابانية",
    tagColor: "#10b981",
    image: "/app-screens/screen-manga.png?v=2",
  },
  {
    id: "manhwa",
    title: "المانهوا الكورية الملونة",
    subtitle: "مكتبة ضخمة من المانهوا الملونة المستمرة والمكتملة مع قارئ عمودي سريع الاستجابة وبدون إعلانات",
    category: "manga",
    tag: "مانهوا ملونة",
    tagColor: "#059669",
    image: "/app-screens/screen-manhwa.png?v=2",
  },
  {
    id: "dubbed-anime",
    title: "مكتبة الأنمي المدبلج للعربية (+193 عمل)",
    subtitle: "أشهر الأنميات المدبلجة للعربية (فريرن، يوميات الصيدلانية، كايجو رقم 8، دراغون بول سوبر، ماشيل، السلايم، موشوكو تينسي) بفرز سريع ومواسم كاملة",
    category: "dubbed",
    tag: "أنمي مدبلج · جديد",
    tagColor: "#14b8a6",
    image: "/app-screens/screen-dubbed-anime.jpg?v=3",
  },
  {
    id: "cartoon2",
    title: "كرتون مدبلج 2 — أحدث أعمال 2026",
    subtitle: "مكتبة إضافية متجددة تضم أحدث أفلام ومسلسلات الكرتون والأنيميشن المدبلج والمترجم لعام 2026 مع تصفية فورية بين الأفلام والمسلسلات",
    category: "dubbed",
    tag: "كرتون مدبلج 2 · جديد",
    tagColor: "#f59e0b",
    image: "/app-screens/screen-cartoon2.jpg?v=3",
  },
  {
    id: "spacetoon",
    title: "مسلسلات وأفلام سبيستون",
    subtitle: "جميع أفلام المحقق كونان المدبلجة (24، 25، 26، 27) ولوبين الثالث وباكوغان حصرياً داخل التطبيق",
    category: "dubbed",
    tag: "سبيستون حصرياً",
    tagColor: "#0891b2",
    image: "/app-screens/screen-spacetoon.png?v=2",
  },
  {
    id: "cartoon",
    title: "كرتون مدبلج ومترجم للعربية",
    subtitle: "مكتبة متكاملة تضم سبونج بوب، نبيل التنس، سكوبي دو، سبايدرمان، وباور رينجرز بجودة عالية",
    category: "dubbed",
    tag: "كرتون عربي",
    tagColor: "#8b5cf6",
    image: "/app-screens/screen-cartoon.png?v=2",
  },
  {
    id: "animation",
    title: "أفلام ومسلسلات الأنيميشن",
    subtitle: "أحدث إنتاجات الأنيميشن العالمية المدبلجة والمترجمة للعربية (200% Wolf، 10 Lives، وقت المغامرة)",
    category: "dubbed",
    tag: "أنيميشن عالمي",
    tagColor: "#ec4899",
    image: "/app-screens/screen-animation.png?v=2",
  },
];

const ALL_FEATURES = [
  {
    number: "01",
    icon: Sparkles,
    title: "قسم الدونغهوا (الأنمي الصيني) الجديد",
    description:
      "مكتبة مستقلة لأقوى أعمال الدونغهوا الصينية مع 3 سيرفرات مخصصة سريعة (DX 1 و DX 2 و DX 3)، وترجمة عربية واضحة مرفوعة لتجنب التداخل، مع ترتيب عناوين ثلاثي (إنجليزي، عربي، أصلي).",
    highlights: [
      "سيرفرات دونغهوا مباشرة مخصصة للتشغيل والتنزيل",
      "معالجة ذكية للترجمة العربية فوق الترجمة المدمجة",
      "تصفح وفلترة كاملة بدون أعمال مستقبلية غير صادرة",
    ],
    accent: "#a855f7",
  },
  {
    number: "02",
    icon: Film,
    title: "أنمي مدبلج (+193)، كرتون مدبلج 2، وسبيستون",
    description:
      "توسعة ضخمة لقسم المدبلج تضم أكثر من 193 أنمي مدبلج للعربية، وقسم «كرتون مدبلج 2» لأحدث أفلام ومسلسلات 2026، بالإضافة إلى مكتبة سبيستون والكرتون والأنيميشن العالمي.",
    highlights: [
      "أكثر من 193 أنمي مدبلج (فريرن، الصيدلانية، كايجو 8)",
      "قسم كرتون مدبلج 2 بأحدث إنتاجات 2026 أفلاماً ومسلسلات",
      "أفلام المحقق كونان ومسلسلات سبيستون الحصرية",
    ],
    accent: "#14b8a6",
  },
  {
    number: "03",
    icon: WifiOff,
    title: "تنزيل مباشر لجميع الأقسام وسيرفرات HLS",
    description:
      "حمّل الحلقات مباشرة على هاتفك من جميع الأقسام (الأنمي، الدونغهوا، المدبلج، الكرتون) مع دعم تنزيل سيرفرات البث السريع (HLS و MP4) وحفظ الترجمة العربية بضغطة زر داخل المشغل.",
    highlights: [
      "دعم كامل لتنزيل سيرفرات HLS و MP4 مباشرة من الهاتف",
      "زر تنزيل سريع داخل المشغل بجانب الصوت",
      "حفظ تلقائي للترجمة العربية للمشاهدة أوفلاين",
    ],
    accent: "#ec4899",
  },
  {
    number: "04",
    icon: FastForward,
    title: "بث مباشر فائق السرعة ومشغل مطوّر",
    description:
      "بث مباشر من هاتفك للسيرفرات بدون بطء أو تقطيع، مع تبديل فوري وسلس بين الوضع الأفقي والعمودي، وأزرار تخطي المقدمة والنهاية واستئناف المشاهدة التلقائي.",
    highlights: [
      "بدء تشغيل فوري وبث مباشر بجودة 1080p FHD",
      "تبديل سلس بين الوضع الأفقي والعمودي بدون تجمّد",
      "تخطي المقدمة والنهاية واستئناف من نفس الثانية",
    ],
    accent: "#0284c7",
  },
  {
    number: "05",
    icon: Tv,
    title: "نسخة تلفاز أندرويد (Android TV) فائقة الاستجابة",
    description:
      "تحسين شامل لسرعة استجابة الريموت (D-Pad) في كامل التطبيق وجميع الأقسام بما فيها الدونغهوا والمدبلج، مع مؤشر تركيز واضح وتسجيل دخول فوري عبر رمز QR.",
    highlights: [
      `تحميل فوري عبر Downloader بالكود: ${DOWNLOADER_CODE}`,
      "استجابة فائقة للريموت ومؤشر تركيز في كل الأقسام",
      "تسجيل دخول بحساب Google عبر مسح QR بالهاتف",
    ],
    accent: "#06b6d4",
  },
  {
    number: "06",
    icon: BookOpen,
    title: "مكتبة المانجا والمانهوا الملونة + الإشعارات",
    description:
      "آلاف الفصول من المانجا اليابانية والمانهوا الكورية الملونة بقارئ عمودي (Webtoon) مخصص وسريع بدون إعلانات، مع مزامنة قائمتي وتنبيهات فورية للحلقات والردود.",
    highlights: [
      "قارئ عمودي سلس مخصص للمانهوا الملونة والمانجا",
      "مزامنة قائمتي وسجل المشاهدة عبر حساب Google",
      "إشعارات فورية للحلقات الجديدة وتعدد المظاهر",
    ],
    accent: "#10b981",
  },
];

export default function DownloadApp({ onBack }: { onBack?: () => void }) {
  const [lightMode, setLightMode] = useState(true);
  const [copiedCode, setCopiedCode] = useState(false);
  const [heroPreviewIndex, setHeroPreviewIndex] = useState(0);
  const [screenFilter, setScreenFilter] = useState<ScreenCategory>("all");
  const [lightboxShot, setLightboxShot] = useState<AppScreenItem | null>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = "تحميل تطبيق انمي نوفا الرسمي | انمي نوفا - Anime Nova";
    const canonical = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    const prevCanonical = canonical?.href;
    if (canonical) {
      canonical.href = `${window.location.origin}/app`;
    }
    return () => {
      document.title = prevTitle;
      if (canonical && prevCanonical) canonical.href = prevCanonical;
    };
  }, []);

  const getScreenById = (id: string) =>
    REAL_SCREENSHOTS.find((item) => item.id === id) || REAL_SCREENSHOTS[0];

  const heroScreens = [
    getScreenById("donghua"),
    getScreenById("dubbed-anime"),
    getScreenById("cartoon2"),
    getScreenById("home"),
    getScreenById("manga"),
    getScreenById("manhwa"),
  ];

  const activeHeroShot = heroScreens[heroPreviewIndex] || REAL_SCREENSHOTS[0];

  const filteredScreenshots =
    screenFilter === "all"
      ? REAL_SCREENSHOTS
      : REAL_SCREENSHOTS.filter((s) => s.category === screenFilter);

  const copyDownloaderCode = () => {
    try {
      navigator.clipboard.writeText(DOWNLOADER_CODE);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    }
  };

  return (
    <div
      dir="rtl"
      className={`min-h-screen font-['Cairo'] transition-colors duration-300 ${
        lightMode ? "bg-[#F4F6FA] text-[#0F172A]" : "bg-[#07090E] text-[#F1F5F9]"
      }`}
    >
      <SEO
        title="تحميل تطبيق انمي نوفا الرسمي | انمي نوفا - Anime Nova"
        description="حمّل تطبيق انمي نوفا الرسمي (Anime Nova APK v1.0.10) للأندرويد وAndroid TV بكود Downloader 2576388 لمشاهدة الأنمي والمانجا وسبيستون مجاناً."
        imageAlt="تحميل تطبيق انمي نوفا Anime Nova APK الرسمي للأندرويد و Android TV"
        path="/app"
      />
      {/* ── Standalone Top Bar (Independent from Web App) ── */}
      <header
        className={`sticky top-0 z-40 backdrop-blur-xl border-b transition-colors ${
          lightMode
            ? "bg-white/90 border-slate-200/80"
            : "bg-[#0B0F17]/90 border-white/[0.08]"
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          {/* Zone 1: Brand Wordmark matching the real app header */}
          <a
            href="/"
            onClick={(e) => {
              if (onBack) {
                e.preventDefault();
                onBack();
              }
            }}
            aria-label="انمي نوفا - Anime Nova"
            className="flex items-center gap-2 shrink-0 select-none"
            dir="ltr"
          >
            <span className="w-1 h-7 rounded-full bg-[#06b6d4]" />
            <span className="flex flex-col leading-none">
              <span className="text-base sm:text-lg font-black tracking-wide leading-none">
                ANIME <span className="text-[#06b6d4]">NOVA</span>
              </span>
              <span
                dir="rtl"
                className={`text-[10px] font-bold mt-0.5 leading-tight ${
                  lightMode ? "text-slate-600" : "text-slate-300"
                }`}
              >
                انمي نوفا
              </span>
            </span>
          </a>

          {/* Zone 2: Clean Single-Line Anchor Links */}
          <nav className="hidden md:flex items-center gap-7 text-xs sm:text-sm font-bold">
            <a
              href="#whats-new"
              className={`transition-colors whitespace-nowrap shrink-0 ${
                lightMode ? "text-purple-700 hover:text-purple-900" : "text-purple-300 hover:text-white"
              }`}
            >
              الجديد في التحديث
            </a>
            <a
              href="#screens"
              className={`transition-colors whitespace-nowrap shrink-0 ${
                lightMode ? "text-slate-600 hover:text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              شاشات التطبيق
            </a>
            <a
              href="#features"
              className={`transition-colors whitespace-nowrap shrink-0 ${
                lightMode ? "text-slate-600 hover:text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              جميع المميزات
            </a>
            <a
              href="#manga-section"
              className={`transition-colors whitespace-nowrap shrink-0 ${
                lightMode ? "text-slate-600 hover:text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              المانجا والمانهوا
            </a>
            <a
              href="#tv-guide"
              className={`transition-colors whitespace-nowrap shrink-0 ${
                lightMode ? "text-slate-600 hover:text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              نسخة التلفاز (Downloader)
            </a>
          </nav>

          {/* Zone 3: Theme Switcher & Web Platform Link */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLightMode((v) => !v)}
              aria-label="تبديل المظهر"
              className={`h-10 px-3 rounded-xl border flex items-center gap-1.5 text-xs font-bold transition-all active:scale-95 whitespace-nowrap shrink-0 ${
                lightMode
                  ? "bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200/70"
                  : "bg-white/5 border-white/10 text-slate-200 hover:bg-white/10"
              }`}
            >
              {lightMode ? (
                <>
                  <Moon className="w-4 h-4 text-indigo-600" />
                  <span className="hidden sm:inline">الوضع الداكن</span>
                </>
              ) : (
                <>
                  <Sun className="w-4 h-4 text-amber-400" />
                  <span className="hidden sm:inline">الوضع الفاتح</span>
                </>
              )}
            </button>

            <a
              href="/"
              onClick={(e) => {
                if (onBack) {
                  e.preventDefault();
                  onBack();
                }
              }}
              className={`h-10 px-3.5 rounded-xl border text-xs font-extrabold flex items-center gap-1.5 transition-all active:scale-95 whitespace-nowrap shrink-0 ${
                lightMode
                  ? "bg-slate-900 text-white border-slate-900 hover:bg-slate-800"
                  : "bg-cyan-500 text-slate-950 border-cyan-400 hover:bg-cyan-400"
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>تصفح الموقع</span>
            </a>
          </div>
        </div>
      </header>

      {/* ── HERO SECTION (Split 2-Column on Desktop, Stacked on Mobile) ── */}
      <section className="relative overflow-hidden pt-8 pb-16 px-4 sm:px-6">
        {/* Ambient Mesh Glow */}
        <div
          className="pointer-events-none absolute -top-24 right-1/4 w-[550px] h-[550px] rounded-full blur-3xl opacity-25"
          style={{
            background:
              "radial-gradient(circle, rgba(6,182,212,0.45) 0%, rgba(124,58,237,0.25) 55%, transparent 100%)",
          }}
        />

        <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-8 items-center relative z-10">
          {/* Right Column: Value Proposition & Download Actions */}
          <div className="lg:col-span-7 text-center lg:text-right space-y-5">
            <div className="inline-flex items-center gap-2 text-xs sm:text-sm font-extrabold text-[#0284c7] dark:text-cyan-400">
              <span>الإصدار الرسمي v{APP_VERSION}</span>
              <span aria-hidden="true">·</span>
              <span>للأندرويد وشاشات التلفاز الذكية Android TV</span>
              <span aria-hidden="true">·</span>
              <span>مجاني بالكامل</span>
            </div>

            <h1 className="text-[32px] sm:text-[46px] lg:text-[50px] font-black leading-[1.18] tracking-tight">
              تحميل تطبيق انمي نوفا الرسمي — الأنمي والمانجا وسبيستون في{" "}
              <span className="text-transparent bg-clip-text bg-gradient-to-l from-[#06b6d4] via-[#0284c7] to-[#7c3aed]">
                Anime Nova
              </span>
            </h1>

            <p
              className={`text-[15px] sm:text-[17px] leading-[1.85] max-w-2xl mx-auto lg:mx-0 font-semibold ${
                lightMode ? "text-slate-600" : "text-slate-300"
              }`}
            >
              تطبيقك العربي الشامل لمشاهدة وتحميل الأنمي المترجم و
              <strong className={lightMode ? "text-slate-900" : "text-white"}>
                قسم الدونغهوا (الأنمي الصيني) الجديد
              </strong>
              ، ومكتبة{" "}
              <strong className={lightMode ? "text-slate-900" : "text-white"}>
                +193 أنمي مدبلج وكرتون مدبلج 2 وسبيستون
              </strong>
              ، مع آلاف فصول{" "}
              <strong className={lightMode ? "text-slate-900" : "text-white"}>
                المانجا والمانهوا الملونة
              </strong>{" "}
              وبث مباشر وتنزيل سريع لجميع الأقسام وسيرفرات HLS على الهاتف وشاشات التلفاز الذكية.
            </p>

            {/* Primary Download Buttons */}
            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-3.5">
              <a
                href={MOBILE_APK_URL}
                download={`Anime-Nova-v${APP_VERSION}.apk`}
                className="w-full sm:w-auto px-7 h-14 rounded-2xl bg-gradient-to-l from-[#0284c7] to-[#06b6d4] hover:brightness-105 text-white font-black text-[15px] flex items-center justify-center gap-3 shadow-[0_12px_30px_rgba(6,182,212,0.32)] transition-transform active:scale-[0.98] whitespace-nowrap"
              >
                <Smartphone className="w-5 h-5 shrink-0" />
                <span>تحميل للأندرويد (نسخة الهاتف)</span>
              </a>

              <a
                href={TV_APK_URL}
                download={`Anime-Nova-TV-v${APP_VERSION}.apk`}
                className={`w-full sm:w-auto px-7 h-14 rounded-2xl font-black text-[15px] flex items-center justify-center gap-3 border transition-transform active:scale-[0.98] whitespace-nowrap ${
                  lightMode
                    ? "bg-[#0F172A] hover:bg-slate-800 text-white border-slate-900 shadow-lg shadow-slate-900/15"
                    : "bg-white/10 hover:bg-white/15 text-white border-white/15 shadow-lg"
                }`}
              >
                <Tv className="w-5 h-5 text-cyan-400 shrink-0" />
                <span>تحميل لشاشات التلفاز (Android TV)</span>
              </a>
            </div>

            {/* Android TV Downloader Code Card */}
            <div
              className={`mt-4 max-w-xl mx-auto lg:mx-0 rounded-2xl p-4 border text-right transition-colors ${
                lightMode
                  ? "bg-white border-slate-200/90 shadow-sm"
                  : "bg-[#111622] border-white/10 shadow-xl"
              }`}
            >
              <div className="flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-11 h-11 rounded-xl bg-cyan-500/12 border border-cyan-500/25 flex items-center justify-center shrink-0 text-[#0284c7] dark:text-cyan-400">
                    <Tv className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-[#0284c7] dark:text-cyan-400">
                      كود تطبيق Downloader لشاشات التلفاز و TV Box
                    </p>
                    <p
                      className={`text-xs font-bold mt-0.5 ${
                        lightMode ? "text-slate-600" : "text-slate-400"
                      }`}
                    >
                      أدخل الرمز في تطبيق Downloader لتحميل نسخة التلفاز مباشرة
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={copyDownloaderCode}
                  className="shrink-0 px-4 py-2.5 rounded-xl bg-[#0F172A] text-white font-mono text-base font-black tracking-widest flex items-center gap-2 hover:bg-slate-800 active:scale-95 transition-all border border-white/10"
                >
                  <span>{DOWNLOADER_CODE}</span>
                  {copiedCode ? (
                    <Check className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4 text-cyan-400" />
                  )}
                </button>
              </div>

              <div
                className={`mt-3 pt-2.5 border-t flex items-center justify-between text-[11px] font-bold ${
                  lightMode ? "border-slate-100 text-slate-500" : "border-white/5 text-slate-400"
                }`}
              >
                <span>أو عبر الرابط المختصر في المتصفح أو Downloader:</span>
                <a
                  href={DOWNLOADER_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-[#0284c7] dark:text-cyan-400 hover:underline flex items-center gap-1"
                  dir="ltr"
                >
                  <span>aftv.news/2576388</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          </div>

          {/* Left Column: Interactive Real App Phone Frame Showcase */}
          <div className="lg:col-span-5 flex flex-col items-center">
            <div className="relative flex items-center justify-center">
              {/* Decorative Glow Behind Phone */}
              <div className="absolute -inset-4 rounded-[48px] bg-gradient-to-tr from-[#06b6d4]/25 via-[#7c3aed]/20 to-transparent blur-2xl pointer-events-none" />

              {/* Realistic Device Frame holding ACTUAL user screenshot without cropping any side */}
              <div className="relative w-[300px] sm:w-[340px] rounded-[34px] p-2.5 bg-[#161922] border-[4px] border-[#2D3343] shadow-[0_30px_70px_rgba(0,0,0,0.38)]">
                {/* Speaker / Camera Notch */}
                <div className="w-16 h-1.5 rounded-full bg-white/15 mx-auto mb-2" />

                <div
                  onClick={() => setLightboxShot(activeHeroShot)}
                  className="relative rounded-[24px] overflow-hidden bg-[#F4F6FA] cursor-pointer group border border-white/10"
                >
                  <img
                    src={activeHeroShot.image}
                    alt={activeHeroShot.title}
                    className="w-full h-auto block transition-transform duration-300 group-hover:scale-[1.01]"
                  />
                  <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/85 via-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-between text-white text-xs font-bold">
                    <span>{activeHeroShot.title}</span>
                    <ZoomIn className="w-4 h-4 text-cyan-400" />
                  </div>
                </div>
              </div>
            </div>

            {/* Quick Screen Switcher Pills under the Hero Phone */}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
              {heroScreens.map((scr, idx) => (
                <button
                  key={scr.id}
                  type="button"
                  onClick={() => setHeroPreviewIndex(idx)}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold transition-all whitespace-nowrap ${
                    heroPreviewIndex === idx
                      ? "bg-[#0284c7] text-white shadow-sm"
                      : lightMode
                        ? "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                        : "bg-white/5 text-slate-300 border border-white/10 hover:bg-white/10"
                  }`}
                >
                  {scr.tag}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ── QUANTITATIVE STATS STRIP ── */}
      <section
        className={`py-9 border-y transition-colors ${
          lightMode ? "bg-white border-slate-200/80" : "bg-[#0C1018] border-white/[0.07]"
        }`}
      >
        <div className="max-w-6xl mx-auto px-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-6 text-center">
            <div>
              <p className="text-2xl sm:text-3xl font-black tabular-nums text-[#0284c7] dark:text-cyan-400">
                +7,500
              </p>
              <p className={`text-xs sm:text-sm font-bold mt-1 ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                أنمي، دونغهوا، ومدبلج عربي
              </p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-black tabular-nums text-emerald-600 dark:text-emerald-400">
                +3,800
              </p>
              <p className={`text-xs sm:text-sm font-bold mt-1 ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                مانجا ومانهوا ملونة مترجمة
              </p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-black tabular-nums">1080p FHD</p>
              <p className={`text-xs sm:text-sm font-bold mt-1 ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                بث مباشر + تنزيل MP4 و HLS لكل الأقسام
              </p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-black tabular-nums text-violet-600 dark:text-violet-400">
                {DOWNLOADER_CODE}
              </p>
              <p className={`text-xs sm:text-sm font-bold mt-1 ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                كود Downloader الرسمي للتلفاز
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ── WHAT'S NEW SHOWCASE (3 NEW SECTIONS + MAJOR UPGRADES) ── */}
      <section
        id="whats-new"
        className={`py-16 px-4 sm:px-6 border-b transition-colors ${
          lightMode ? "bg-gradient-to-b from-white to-[#F4F6FA] border-slate-200/80" : "bg-[#0A0E17] border-white/[0.07]"
        }`}
      >
        <div className="max-w-7xl mx-auto">
          <div className="text-center max-w-3xl mx-auto mb-10 space-y-2.5">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-purple-500/12 border border-purple-500/25 text-xs font-extrabold text-purple-600 dark:text-purple-300">
              <Sparkles className="w-3.5 h-3.5" />
              <span>أحدث الإضافات والتحديثات داخل التطبيق · v{APP_VERSION}</span>
            </div>
            <h2 className="text-2xl sm:text-4xl font-black leading-tight">
              أقسام جديدة كلياً وتطوير شامل للبث المباشر والتنزيل
            </h2>
            <p className={`text-xs sm:text-base font-semibold leading-relaxed ${lightMode ? "text-slate-600" : "text-slate-300"}`}>
              أضفنا قسم الدونغهوا المستقل ومكتبة الأنمي المدبلج (+193 عمل) وقسم كرتون مدبلج 2، مع تسريع البث المباشر من الهاتف وتفعيل التنزيل المباشر لجميع الأقسام وسيرفرات HLS.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-10">
            {[
              getScreenById("donghua"),
              getScreenById("dubbed-anime"),
              getScreenById("cartoon2"),
            ].map((shot) => (
              <div
                key={shot.id}
                onClick={() => setLightboxShot(shot)}
                className={`group cursor-pointer rounded-3xl p-5 border flex flex-col items-center text-center transition-all hover:-translate-y-1.5 ${
                  lightMode
                    ? "bg-white border-slate-200/90 shadow-md hover:shadow-xl"
                    : "bg-[#111622] border-white/[0.09] hover:border-purple-400/40 shadow-2xl"
                }`}
              >
                <div className="w-full max-w-[270px] rounded-[28px] p-2 bg-[#161922] border-[3px] border-[#2D3343] shadow-xl">
                  <div className="w-12 h-1 rounded-full bg-white/15 mx-auto mb-1.5" />
                  <div className="relative rounded-[20px] overflow-hidden bg-[#0B0F17]">
                    <img
                      src={shot.image}
                      alt={shot.title}
                      loading="lazy"
                      className="w-full h-auto block transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                      <span className="opacity-0 group-hover:opacity-100 transition-opacity px-3 py-1.5 rounded-xl bg-black/80 text-white text-[11px] font-bold flex items-center gap-1.5 shadow-lg">
                        <ZoomIn className="w-3.5 h-3.5 text-cyan-400" />
                        <span>معاينة بالحجم الكامل</span>
                      </span>
                    </div>
                  </div>
                </div>
                <div className="mt-4 space-y-1.5 px-1">
                  <span className="inline-block text-[11px] font-extrabold" style={{ color: shot.tagColor }}>
                    {shot.tag}
                  </span>
                  <h3 className="text-base sm:text-lg font-black">{shot.title}</h3>
                  <p className={`text-xs font-semibold leading-relaxed ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                    {shot.subtitle}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              {
                title: "بث مباشر فائق السرعة",
                desc: "تشغيل الحلقات مباشرة من الهاتف بأقل زمن استجابة وبدون تقطيع على جميع الجودات.",
                color: "#06b6d4",
              },
              {
                title: "تنزيل مباشر MP4 و HLS",
                desc: "تفعيل التنزيل المباشر لجميع الأقسام وسيرفرات HLS مع حفظ الترجمة العربية للمشاهدة أوفلاين.",
                color: "#ec4899",
              },
              {
                title: "مشغل سلس وبدون تجمّد",
                desc: "تبديل فوري وناعم بين الوضع الأفقي والعمودي، مع رفع الترجمة العربية فوق الترجمة المدمجة.",
                color: "#a855f7",
              },
              {
                title: "استجابة فائقة للتلفاز",
                desc: "تحسين كبير لسرعة استجابة الريموت ومؤشر التركيز (D-Pad) في جميع الأقسام والدونغهوا.",
                color: "#14b8a6",
              },
            ].map((item, idx) => (
              <div
                key={idx}
                className={`rounded-2xl p-4 border text-right ${
                  lightMode
                    ? "bg-white border-slate-200/90 shadow-sm"
                    : "bg-[#111622] border-white/[0.08]"
                }`}
              >
                <div className="flex items-center gap-2 font-black text-sm mb-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: item.color }} />
                  <span>{item.title}</span>
                </div>
                <p className={`text-xs font-semibold leading-relaxed ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                  {item.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── ORIGINAL APP SCREENSHOTS GALLERY ("صور التطبيق الأصلية") ── */}
      <section id="screens" className="py-16 px-4 sm:px-6 max-w-7xl mx-auto">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
          <div>
            <p className="text-xs font-extrabold text-[#0284c7] dark:text-cyan-400 mb-1.5">
              واجهة عربية عصرية · استجابة فورية · بدون إعلانات
            </p>
            <h2 className="text-2xl sm:text-4xl font-black">
              لقطات حقيقية من داخل تطبيق <span className="text-[#0284c7] dark:text-cyan-400">Anime NOVA</span>
            </h2>
          </div>

          {/* Interactive Category Filter Buttons */}
          <div
            className={`flex items-center gap-1.5 p-1.5 rounded-2xl border self-start md:self-auto overflow-x-auto max-w-full ${
              lightMode ? "bg-white border-slate-200" : "bg-[#111622] border-white/10"
            }`}
          >
            {[
              { id: "all", label: "الكل (11 شاشة)" },
              { id: "anime", label: "الأنمي والدونغهوا" },
              { id: "dubbed", label: "المدبلج وسبيستون" },
              { id: "manga", label: "المانجا والمانهوا" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setScreenFilter(tab.id as ScreenCategory)}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all whitespace-nowrap shrink-0 ${
                  screenFilter === tab.id
                    ? "bg-[#0284c7] text-white shadow-sm"
                    : lightMode
                      ? "text-slate-600 hover:text-slate-950"
                      : "text-slate-300 hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Grid of Real Original Screenshots inside Uncropped Device Mockups */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {filteredScreenshots.map((shot) => (
            <div
              key={shot.id}
              onClick={() => setLightboxShot(shot)}
              className={`group cursor-pointer rounded-3xl p-4 border flex flex-col items-center text-center transition-all hover:-translate-y-1 ${
                lightMode
                  ? "bg-white border-slate-200/90 shadow-sm hover:shadow-xl"
                  : "bg-[#111622] border-white/[0.08] hover:border-cyan-500/40 shadow-xl"
              }`}
            >
              {/* Full-Ratio Device Bezel (No Cropping on Any Edge) */}
              <div className="w-full max-w-[290px] rounded-[26px] p-2 bg-[#161922] border-[3px] border-[#2D3343] shadow-lg">
                <div className="w-12 h-1 rounded-full bg-white/15 mx-auto mb-1.5" />
                <div className="relative rounded-[18px] overflow-hidden bg-[#F4F6FA]">
                  <img
                    src={shot.image}
                    alt={shot.title}
                    loading="lazy"
                    className="w-full h-auto block transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                    <span className="opacity-0 group-hover:opacity-100 transition-opacity px-3 py-1.5 rounded-xl bg-black/80 text-white text-[11px] font-bold flex items-center gap-1.5 shadow-lg">
                      <ZoomIn className="w-3.5 h-3.5 text-cyan-400" />
                      <span>تكبير الصورة كاملة</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Caption */}
              <div className="mt-4 space-y-1 px-1">
                <span
                  className="text-[11px] font-extrabold"
                  style={{ color: shot.tagColor }}
                >
                  {shot.tag}
                </span>
                <h3 className="text-base font-black">{shot.title}</h3>
                <p
                  className={`text-xs font-semibold leading-relaxed ${
                    lightMode ? "text-slate-600" : "text-slate-400"
                  }`}
                >
                  {shot.subtitle}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ── MANGA & MANHWA SPOTLIGHT SECTION ── */}
      <section
        id="manga-section"
        className={`py-16 px-4 sm:px-6 border-t transition-colors ${
          lightMode ? "bg-white border-slate-200/80" : "bg-[#0C1018] border-white/[0.07]"
        }`}
      >
        <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-5 text-right">
            <p className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
              حصرياً داخل تطبيق Anime NOVA · بدون أي إعلانات
            </p>
            <h2 className="text-2xl sm:text-4xl font-black leading-tight">
              أضخم مكتبة للمانجا اليابانية والمانهوا الكورية الملونة
            </h2>
            <p
              className={`text-sm sm:text-base leading-relaxed font-semibold ${
                lightMode ? "text-slate-600" : "text-slate-300"
              }`}
            >
              لا حاجة لتصفح مواقع مليئة بالإعلانات المنبثقة بعد اليوم. يوفر لك تطبيق{" "}
              <strong>Anime NOVA</strong> قسماً متكاملاً يجمع أشهر أعمال المانجا (مثل{" "}
              <strong>ون بيس، هنتر إكس هنتر، بيرسيرك، الارتقاء المنفرد، البرسيم الأسود</strong>) ومئات أعمال المانهوا الملونة المستمرة والمكتملة.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2">
              {[
                {
                  title: "قارئ عمودي (Webtoon) فائق السرعة",
                  desc: "تمرير عمودي ناعم ومريح للعين لقراءة فصول المانهوا الملونة والمانجا بدقة كاملة.",
                },
                {
                  title: "تقسيم ذكي وتصفية فورية",
                  desc: "تنقل بلمسة واحدة بين المانجا، المانهوا الملونة، الأعمال المستمرة، والمكتملة.",
                },
                {
                  title: "تحديث يومي للفصول الجديدة",
                  desc: "تُضاف أحدث الفصول المترجمة للعربية تلقائياً مع حفظ تقدم القراءة.",
                },
                {
                  title: "تجربة نظيفة 100% بلا إعلانات",
                  desc: "استمتع بالقراءة المتواصلة بدون أي نوافذ إعلانية تعيق القراءة.",
                },
              ].map((item, i) => (
                <div
                  key={i}
                  className={`p-4 rounded-2xl border ${
                    lightMode
                      ? "bg-[#F4F6FA] border-slate-200/80"
                      : "bg-[#131926] border-white/[0.08]"
                  }`}
                >
                  <div className="flex items-center gap-2 font-black text-sm mb-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className={`text-xs font-semibold leading-relaxed ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Dual Phone Preview: Manga + Manhwa Original Screenshots (Uncropped) */}
          <div className="lg:col-span-6 grid grid-cols-2 gap-3 sm:gap-5 items-start">
            <div
              onClick={() => setLightboxShot(getScreenById("manga"))}
              className="w-full rounded-[26px] p-2 bg-[#161922] border-[3px] border-[#2D3343] shadow-2xl cursor-pointer transition-transform hover:-translate-y-1.5"
            >
              <div className="w-10 h-1 rounded-full bg-white/15 mx-auto mb-1.5" />
              <div className="rounded-[18px] overflow-hidden bg-[#F4F6FA]">
                <img
                  src="/app-screens/screen-manga.png?v=2"
                  alt="المانجا المترجمة"
                  className="w-full h-auto block"
                />
              </div>
              <p className="text-center text-white text-xs font-extrabold mt-2">مكتبة المانجا المترجمة</p>
            </div>

            <div
              onClick={() => setLightboxShot(getScreenById("manhwa"))}
              className="w-full rounded-[26px] p-2 bg-[#161922] border-[3px] border-[#2D3343] shadow-2xl cursor-pointer transition-transform hover:-translate-y-1.5 mt-4 sm:mt-6"
            >
              <div className="w-10 h-1 rounded-full bg-white/15 mx-auto mb-1.5" />
              <div className="rounded-[18px] overflow-hidden bg-[#F4F6FA]">
                <img
                  src="/app-screens/screen-manhwa.png?v=2"
                  alt="المانهوا الملونة"
                  className="w-full h-auto block"
                />
              </div>
              <p className="text-center text-white text-xs font-extrabold mt-2">المانهوا الكورية الملونة</p>
            </div>
          </div>
        </div>
      </section>

      {/* ── ALL 6 CORE FEATURES GRID ── */}
      <section id="features" className="py-16 px-4 sm:px-6 max-w-7xl mx-auto">
        <div className="text-center max-w-2xl mx-auto mb-12">
          <p className="text-xs font-extrabold text-[#0284c7] dark:text-cyan-400 mb-2">
            كل ما يحتاجه متابع الأنمي والمانجا في مكان واحد
          </p>
          <h2 className="text-2xl sm:text-4xl font-black">
            مميزات تطبيق Anime NOVA للهاتف والتلفاز
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {ALL_FEATURES.map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.number}
                className={`rounded-3xl p-6 border flex flex-col justify-between transition-all ${
                  lightMode
                    ? "bg-white border-slate-200/90 shadow-sm hover:border-slate-300"
                    : "bg-[#111622] border-white/[0.08] hover:border-white/20"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div
                      className="w-12 h-12 rounded-2xl flex items-center justify-center"
                      style={{
                        backgroundColor: `${feat.accent}18`,
                        color: feat.accent,
                      }}
                    >
                      <Icon className="w-6 h-6" />
                    </div>
                    <span
                      className={`text-sm font-mono font-black ${
                        lightMode ? "text-slate-400" : "text-slate-500"
                      }`}
                    >
                      {feat.number}.
                    </span>
                  </div>

                  <h3 className="text-lg font-black mb-2">{feat.title}</h3>
                  <p
                    className={`text-xs sm:text-[13px] leading-relaxed font-semibold ${
                      lightMode ? "text-slate-600" : "text-slate-300"
                    }`}
                  >
                    {feat.description}
                  </p>
                </div>

                <div
                  className={`mt-5 pt-4 border-t space-y-2 ${
                    lightMode ? "border-slate-100" : "border-white/[0.06]"
                  }`}
                >
                  {feat.highlights.map((h, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs font-bold">
                      <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: feat.accent }} />
                      <span>{h}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── ANDROID TV & DOWNLOADER DEDICATED SECTION ── */}
      <section id="tv-guide" className="py-12 px-4 sm:px-6 max-w-6xl mx-auto">
        <div className="rounded-[32px] p-6 sm:p-10 bg-gradient-to-br from-[#0F172A] via-[#111827] to-[#1E1B4B] text-white border border-cyan-500/30 shadow-2xl">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-4 text-right">
              <div className="inline-flex items-center gap-2 text-xs font-extrabold text-cyan-300">
                <Tv className="w-4 h-4" />
                <span>نسخة شاشات التلفاز الذكية · Android TV & Google TV & Fire Stick</span>
              </div>

              <h2 className="text-2xl sm:text-3xl font-black leading-snug">
                ثبّت تطبيق التلفاز في ثوانٍ عبر كود Downloader
              </h2>

              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed font-semibold">
                تم تحديث نسخة التلفاز بالكامل لتوفير تحكم سلس ومرئي بالريموت (D-Pad) في جميع الأقسام والفلاتر وصفحة الشخصيات، مع زر تخطي المقدمة والنهاية أعلى شريط التقدم وتسجيل الدخول السريع عبر رمز QR.
              </p>

              <div className="space-y-3 pt-2">
                <div className="flex items-start gap-3">
                  <span className="w-7 h-7 rounded-lg bg-cyan-500 text-slate-950 font-black text-xs flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-white/90">
                    افتح تطبيق <strong className="text-cyan-300">Downloader</strong> على شاشة التلفاز من متجر Google Play.
                  </p>
                </div>
                <div className="flex items-start gap-3">
                  <span className="w-7 h-7 rounded-lg bg-cyan-500 text-slate-950 font-black text-xs flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-white/90">
                    أدخل الكود الرقمي <strong className="font-mono text-amber-300 text-base">{DOWNLOADER_CODE}</strong> واضغط على <strong className="text-cyan-300">Go</strong>.
                  </p>
                </div>
                <div className="flex items-start gap-3">
                  <span className="w-7 h-7 rounded-lg bg-cyan-500 text-slate-950 font-black text-xs flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-white/90">
                    سيتم تنزيل أحدث نسخة (<strong className="font-mono text-emerald-300">nova.apk</strong>) وتثبيتها مباشرة على تلفازك.
                  </p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white/[0.06] border border-white/15 rounded-3xl p-6 text-center space-y-4 backdrop-blur-md">
              <Tv className="w-12 h-12 text-cyan-400 mx-auto" />
              <div>
                <p className="text-xs font-bold text-slate-300">كود تطبيق Downloader للتلفاز</p>
                <p className="text-4xl font-mono font-black text-amber-300 tracking-widest mt-1 tabular-nums">
                  {DOWNLOADER_CODE}
                </p>
              </div>
              <div className="flex flex-col gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={copyDownloaderCode}
                  className="h-12 rounded-2xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 transition-transform active:scale-95"
                >
                  {copiedCode ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedCode ? "تم نسخ الكود بنجاح!" : "نسخ كود Downloader (2576388)"}</span>
                </button>
                <a
                  href={TV_APK_URL}
                  download={`Anime-Nova-TV-v${APP_VERSION}.apk`}
                  className="h-12 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 transition-transform active:scale-95"
                >
                  <Download className="w-4 h-4 text-cyan-300" />
                  <span>تحميل ملف التلفاز مباشرة (nova.apk)</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── OFFICIAL FAQ SECTION (Matches FAQPage JSON-LD for Google Rich Snippets) ── */}
      <section id="faq" aria-label="الأسئلة الشائعة حول تطبيق انمي نوفا" className="py-12 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-8">
            <h2 className="text-2xl sm:text-3xl font-black">
              الأسئلة الشائعة حول تطبيق انمي نوفا (Anime Nova)
            </h2>
            <p className={`mt-2 text-xs sm:text-sm font-semibold ${lightMode ? "text-slate-600" : "text-slate-400"}`}>
              إجابات سريعة حول تحميل وتثبيت تطبيق انمي نوفا الرسمي على الأندرويد وشاشات التلفاز الذكية
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[
              {
                q: "ما هو موقع وتطبيق انمي نوفا (Anime Nova) الرسمي؟",
                a: "انمي نوفا (أنمي نوفا - Anime Nova) هو الموقع والتطبيق العربي الرسمي لمشاهدة وتحميل الأنمي المترجم والمدبلج والدونغهوا، وقراءة المانجا والمانهوا، ومسلسلات سبيستون والكرتون بجودة FHD مجاناً وبدون إعلانات.",
              },
              {
                q: "كيف أحمّل تطبيق انمي نوفا APK للأندرويد؟",
                a: `يمكنك تحميل تطبيق انمي نوفا الرسمي (Anime Nova APK v${APP_VERSION}) مباشرة من هذه الصفحة الرسمية بالضغط على زر تحميل نسخة الهاتف وتثبيت ملف Anime-Nova.apk مجاناً.`,
              },
              {
                q: "ما هو كود Downloader لتثبيت تطبيق انمي نوفا على التلفاز الذكي؟",
                a: "لتثبيت تطبيق انمي نوفا (Anime Nova) على شاشات Android TV و Google TV و Fire TV، افتح تطبيق Downloader وأدخل الكود الرقمي 2576388 أو افتح الرابط المختصر aftv.news/2576388.",
              },
              {
                q: "هل تطبيق انمي نوفا (Anime Nova) مجاني وبدون إعلانات؟",
                a: "نعم، تطبيق وموقع انمي نوفا مجاني بالكامل ويوفر بثاً مباشراً سريعاً وتحميلاً أوفلاين لجميع الأقسام وسيرفرات HLS بدون إعلانات منبثقة مزعجة.",
              },
            ].map((item) => (
              <article
                key={item.q}
                className={`rounded-2xl p-5 border text-right transition-colors ${
                  lightMode
                    ? "bg-white border-slate-200/90 shadow-sm"
                    : "bg-[#111622] border-white/10"
                }`}
              >
                <h3 className="text-sm sm:text-base font-black mb-2">{item.q}</h3>
                <p className={`text-xs sm:text-sm leading-relaxed font-semibold ${lightMode ? "text-slate-600" : "text-slate-300"}`}>
                  {item.a}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ── QUIET STANDALONE FOOTER ── */}
      <footer
        className={`mt-10 py-10 px-4 border-t text-center text-xs font-bold ${
          lightMode
            ? "bg-white border-slate-200/80 text-slate-500"
            : "bg-[#090C12] border-white/[0.07] text-slate-400"
        }`}
      >
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2" dir="ltr">
            <span className="w-1 h-5 rounded-full bg-[#06b6d4]" />
            <span className="text-base font-black text-slate-900 dark:text-white">
              ANIME <span className="text-[#06b6d4]">NOVA</span>
            </span>
            <span className="text-xs opacity-75">v{APP_VERSION}</span>
          </div>

          <div className="flex items-center gap-5 flex-wrap justify-center">
            <a href={MOBILE_APK_URL} download className="hover:text-[#06b6d4] transition-colors">
              تطبيق الهاتف (APK)
            </a>
            <a href={TV_APK_URL} download className="hover:text-[#06b6d4] transition-colors">
              تطبيق التلفاز (TV APK)
            </a>
            <a
              href="https://t.me/Anime_NOVA_0"
              target="_blank"
              rel="noreferrer"
              className="hover:text-[#06b6d4] transition-colors"
            >
              قناة تيليجرام الرسمية
            </a>
            <a
              href="/"
              onClick={(e) => {
                if (onBack) {
                  e.preventDefault();
                  onBack();
                }
              }}
              className="hover:text-[#06b6d4] transition-colors"
            >
              موقع انمي نوفا الرسمي
            </a>
            <a href="/browse" className="hover:text-[#06b6d4] transition-colors">
              الأنمي المترجم
            </a>
            <a href="/manga" className="hover:text-[#06b6d4] transition-colors">
              المانجا والمانهوا
            </a>
            <a href="/spacetoon" className="hover:text-[#06b6d4] transition-colors">
              سبيستون والمدبلج
            </a>
          </div>
        </div>
      </footer>

      {/* ── LIGHTBOX MODAL FOR FULL-SIZE SCREENSHOT INSPECTION ── */}
      {lightboxShot && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md p-4 flex items-center justify-center"
          onClick={() => setLightboxShot(null)}
        >
          <div
            className="relative max-w-sm w-full flex flex-col items-center"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxShot(null)}
              aria-label="إغلاق المعاينة"
              className="mb-3 self-start w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="w-full max-w-[310px] rounded-[34px] p-2 bg-[#161922] border-2 border-white/20 shadow-2xl overflow-hidden">
              <img
                src={lightboxShot.image}
                alt={lightboxShot.title}
                className="w-full h-auto rounded-[26px] block"
              />
            </div>
            <h4 className="mt-3 text-base font-black text-white">{lightboxShot.title}</h4>
            <p className="text-xs text-white/70 text-center mt-1">{lightboxShot.subtitle}</p>
          </div>
        </div>
      )}
    </div>
  );
}
