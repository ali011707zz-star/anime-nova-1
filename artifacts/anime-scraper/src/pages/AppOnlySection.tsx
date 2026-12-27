import { useState } from "react";
import { Link, useLocation } from "wouter";
import {
  BookOpen,
  Tv,
  Download,
  Smartphone,
  Home,
  Check,
  Copy,
  Compass,
} from "lucide-react";
import SEO from "@/components/SEO";
import { classifyAppOnlyPath } from "@/lib/webTheme.mjs";

const APP_VERSION = "1.0.15";
const APK_URL = `/Anime-Nova.apk?v=${APP_VERSION}`;
const DOWNLOADER_CODE = "2576388";

export default function AppOnlySection({
  forcedCategory,
}: {
  forcedCategory?: "manga" | "cartoon" | "spacetoon" | "animation";
}) {
  const [location] = useLocation();
  const [copied, setCopied] = useState(false);

  const info = forcedCategory
    ? classifyAppOnlyPath(`/${forcedCategory}`)
    : classifyAppOnlyPath(location);

  const isManga = info.category === "manga";
  const Icon = isManga ? BookOpen : Tv;

  const features = isManga
    ? [
        "آلاف فصول المانجا اليابانية والمانهوا الكورية الملونة بجودة عالية",
        "قارئ سريع وسلس بوضع القراءة الطولي والليلي المريح للعين",
        "حفظ تلقائي لآخر فصل قرأته ومزامنة المفضلة عبر حسابك",
      ]
    : [
        "مكتبة كاملة لأقسام الكرتون المدبلج والمترجم وسبيستون والأنيميشن",
        "مشغّل سريع بدقة عالية مع إمكانية تنزيل الحلقات للمشاهدة بدون إنترنت",
        "يعمل على هواتف الأندرويد وشاشات التلفاز الذكية Android TV مجاناً",
      ];

  const handleCopyCode = () => {
    try {
      navigator.clipboard.writeText(DOWNLOADER_CODE);
    } catch {}
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  return (
    <main
      dir="rtl"
      className="min-h-[75vh] w-full flex items-center justify-center py-12 px-4"
      style={{ backgroundColor: "var(--bg-base)" }}
    >
      <SEO
        title={`${info.title} | انمي نوفا`}
        description={info.subtitle}
        path={location || "/app"}
        noIndex
      />

      <div
        className="w-full max-w-xl rounded-2xl border p-6 sm:p-9 text-right"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-3.5">
          <div
            className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
            style={{
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent-primary)",
            }}
          >
            <Icon className="w-6 h-6" />
          </div>
          <div>
            <p
              className="text-[12px] font-bold"
              style={{ color: "var(--accent-primary)" }}
            >
              حصري لتطبيق انمي نوفا الرسمي
            </p>
            <h1
              className="text-xl sm:text-2xl font-extrabold leading-snug mt-0.5"
              style={{ color: "var(--text-main)" }}
            >
              {info.title}
            </h1>
          </div>
        </div>

        <p
          className="mt-4 text-[14.5px] leading-7"
          style={{ color: "var(--text-secondary)" }}
        >
          {info.subtitle}
        </p>

        {/* Quiet feature list */}
        <ul
          className="mt-5 pt-5 border-t space-y-2.5 text-[13.5px]"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {features.map((feat) => (
            <li key={feat} className="flex items-start gap-2.5">
              <Check
                className="w-4 h-4 shrink-0 mt-1"
                style={{ color: "var(--accent-primary)" }}
              />
              <span>{feat}</span>
            </li>
          ))}
        </ul>

        {/* Actions */}
        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          <a
            href={APK_URL}
            className="flex-1 h-12 rounded-xl font-bold text-[14px] flex items-center justify-center gap-2 nova-btn-primary active:scale-[0.99]"
          >
            <Download className="w-4 h-4" />
            <span>تحميل التطبيق للأندرويد (v{APP_VERSION})</span>
          </a>

          <Link
            href="/app"
            className="h-12 px-5 rounded-xl border font-bold text-[14px] flex items-center justify-center gap-2 hover:opacity-90"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-main)",
            }}
          >
            <Smartphone className="w-4 h-4" />
            <span>صفحة التطبيق والتلفاز</span>
          </Link>
        </div>

        {/* TV Downloader Code Strip */}
        <div
          className="mt-4 p-3.5 rounded-xl border flex items-center justify-between gap-3"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="text-[12.5px]">
            <span style={{ color: "var(--text-muted)" }}>
              لشاشات التلفاز (Downloader):{" "}
            </span>
            <span
              className="font-mono font-bold tabular-nums tracking-wider"
              style={{ color: "var(--text-main)" }}
            >
              {DOWNLOADER_CODE}
            </span>
          </div>
          <button
            type="button"
            onClick={handleCopyCode}
            className="h-8 px-3 rounded-lg border text-[12px] font-bold flex items-center gap-1.5 shrink-0"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
              color: "var(--accent-primary)",
            }}
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? "تم النسخ" : "نسخ الكود"}</span>
          </button>
        </div>

        {/* Web fallback links */}
        <div
          className="mt-6 pt-4 border-t flex flex-wrap items-center justify-between gap-3 text-[13px] font-bold"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <Link
            href="/browse"
            className="inline-flex items-center gap-1.5 hover:underline"
            style={{ color: "var(--accent-primary)" }}
          >
            <Compass className="w-4 h-4" />
            <span>تصفح الأنمي المترجم على الموقع</span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 hover:underline"
            style={{ color: "var(--text-muted)" }}
          >
            <Home className="w-4 h-4" />
            <span>العودة للرئيسية</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
