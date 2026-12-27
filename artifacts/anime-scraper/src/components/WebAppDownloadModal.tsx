import { Download, Smartphone, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";

const APP_VERSION = "1.0.15";
const APK_URL = `/Anime-Nova.apk?v=${APP_VERSION}`;
const DISMISS_KEY = "nova-app-prompt-dismissed";

export function WebAppDownloadModal() {
  const [location, navigate] = useLocation();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (location !== "/" && location !== "") {
      setOpen(false);
      return;
    }
    try {
      if (sessionStorage.getItem(DISMISS_KEY) === "1") return;
    } catch {}
    const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
    const isBot =
      (typeof navigator !== "undefined" && Boolean((navigator as any).webdriver)) ||
      /bot|google|crawl|spider|slurp|bing|duckduck|yandex|baidu|lighthouse|inspection|headless/i.test(ua);
    if (isBot) return;

    const timer = window.setTimeout(() => setOpen(true), 15000);
    return () => window.clearTimeout(timer);
  }, [location]);

  const dismiss = () => {
    setOpen(false);
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {}
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      dir="rtl"
      role="presentation"
      onClick={dismiss}
    >
      <div
        className="relative w-full max-w-sm rounded-2xl border p-6 text-right shadow-2xl"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-strong)",
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-app-download-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label="إغلاق"
          className="absolute left-3.5 top-3.5 w-9 h-9 rounded-xl border flex items-center justify-center"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-muted)",
          }}
        >
          <X className="w-4 h-4" />
        </button>

        <div
          className="w-11 h-11 rounded-xl flex items-center justify-center mb-3"
          style={{
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent-primary)",
          }}
        >
          <Smartphone className="w-5 h-5" />
        </div>

        <h2
          id="web-app-download-title"
          className="text-lg font-extrabold"
          style={{ color: "var(--text-main)" }}
        >
          حمّل تطبيق انمي نوفا الرسمي
        </h2>
        <p
          className="mt-2 text-[13.5px] leading-6"
          style={{ color: "var(--text-secondary)" }}
        >
          احصل على المانجا والمانهوا وجميع أقسام الكرتون وسبيستون والأنيميشن مع التنزيل المباشر وتجربة أسرع على الأندرويد وAndroid TV.
        </p>

        <div className="mt-5 flex flex-col gap-2.5">
          <a
            href={APK_URL}
            onClick={dismiss}
            className="h-11 rounded-xl font-bold text-[13.5px] flex items-center justify-center gap-2 nova-btn-primary"
          >
            <Download className="w-4 h-4" />
            <span>تحميل للأندرويد (v{APP_VERSION})</span>
          </a>
          <button
            type="button"
            onClick={() => {
              dismiss();
              navigate("/app");
            }}
            className="h-10 rounded-xl border font-bold text-[13px]"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-main)",
            }}
          >
            التفاصيل ونسخة التلفاز
          </button>
        </div>
      </div>
    </div>
  );
}
