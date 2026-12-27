import { Menu, Search, Download, User, X, Send } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useState } from "react";
import { useAuth } from "@/lib/auth-context";

const DESKTOP_LINKS = [
  { label: "الرئيسية", href: "/" },
  { label: "تصفح الأنمي", href: "/browse" },
  { label: "الجدول", href: "/schedule" },
  { label: "المانجا", href: "/manga" },
  { label: "الكرتون", href: "/cartoon" },
];

export function Header({ onMenuClick }: { onMenuClick: () => void }) {
  const [location, navigate] = useLocation();
  const { user } = useAuth();
  const [showTg, setShowTg] = useState(() => {
    try {
      return sessionStorage.getItem("nova-tg-banner-dismissed") !== "1";
    } catch {
      return true;
    }
  });

  const dismissTg = () => {
    setShowTg(false);
    try {
      sessionStorage.setItem("nova-tg-banner-dismissed", "1");
    } catch {}
  };

  const isLinkActive = (href: string) => {
    if (href === "/") return location === "/" || location === "";
    if (href === "/cartoon") {
      return (
        location.startsWith("/cartoon") ||
        location.startsWith("/spacetoon") ||
        location.startsWith("/animation") ||
        location.startsWith("/dubbed") ||
        location.startsWith("/aw-dubbed") ||
        location.startsWith("/stardima")
      );
    }
    return location.startsWith(href);
  };

  return (
    <header
      className="sticky top-0 z-50 backdrop-blur-xl border-b"
      style={{
        backgroundColor: "var(--header-bg)",
        borderColor: "var(--border-subtle)",
      }}
      dir="rtl"
    >
      {showTg && (
        <div
          className="relative flex items-center justify-center gap-2 px-9 py-1.5 text-[11px] border-b"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <Send className="w-3 h-3 shrink-0" style={{ color: "var(--accent-primary)" }} />
          <a
            href="https://t.me/Anime_NOVA_0"
            target="_blank"
            rel="noreferrer"
            className="font-semibold truncate hover:underline"
          >
            قناة انمي نوفا الرسمية على تيليجرام — انضم الآن
          </a>
          <button
            type="button"
            onClick={dismissTg}
            aria-label="إغلاق شريط تيليجرام"
            className="absolute left-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center opacity-60 hover:opacity-100"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="nova-container h-14 md:h-16 flex items-center justify-between gap-4 md:gap-8">
        {/* Zone 1: Brand + Mobile Menu Trigger */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onMenuClick}
            aria-label="القائمة الجانبية"
            className="w-10 h-10 rounded-xl flex items-center justify-center border hover:opacity-90 active:scale-95"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-main)",
            }}
          >
            <Menu className="w-5 h-5" />
          </button>

          <Link
            href="/"
            aria-label="انمي نوفا — الصفحة الرئيسية"
            className="flex items-center gap-2 shrink-0 select-none"
            dir="ltr"
          >
            <span
              className="w-1 h-6 rounded-full"
              style={{ backgroundColor: "var(--accent-primary)" }}
            />
            <span className="text-[17px] md:text-[18px] font-extrabold tracking-wide whitespace-nowrap leading-none">
              <span style={{ color: "var(--text-main)" }}>ANIME </span>
              <span style={{ color: "var(--accent-primary)" }}>NOVA</span>
            </span>
          </Link>
        </div>

        {/* Zone 2: Clean Desktop Navigation Links (5 single-line items) */}
        <nav
          aria-label="التنقل الرئيسي"
          className="hidden md:flex items-center gap-6 lg:gap-7"
        >
          {DESKTOP_LINKS.map((item) => {
            const active = isLinkActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className="relative py-2 text-[14px] font-bold whitespace-nowrap shrink-0 transition-colors"
                style={{
                  color: active ? "var(--text-main)" : "var(--text-muted)",
                }}
              >
                <span className="hover:opacity-100">{item.label}</span>
                {active && (
                  <span
                    className="absolute bottom-0 inset-x-0 h-[2px] rounded-full"
                    style={{ backgroundColor: "var(--accent-primary)" }}
                  />
                )}
              </Link>
            );
          })}
        </nav>

        {/* Zone 3: Search + Account + Primary App CTA */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => navigate("/search")}
            aria-label="البحث عن أنمي"
            className="h-10 px-3 sm:px-3.5 rounded-xl border flex items-center gap-2 text-[13px] font-semibold hover:opacity-90"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-muted)",
            }}
          >
            <Search className="w-4 h-4 shrink-0" />
            <span className="hidden lg:inline whitespace-nowrap">ابحث عن أنمي...</span>
          </button>

          <Link
            href={user ? "/profile" : "/library"}
            aria-label={user ? "الملف الشخصي" : "قائمتي"}
            className="hidden md:flex w-10 h-10 rounded-xl border items-center justify-center overflow-hidden hover:opacity-90"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            {user?.profileImageUrl ? (
              <img
                src={user.profileImageUrl}
                alt={user.displayName || "الحساب"}
                className="w-full h-full object-cover"
              />
            ) : (
              <User className="w-4 h-4" />
            )}
          </Link>

          <Link
            href="/app"
            aria-label="تحميل تطبيق انمي نوفا"
            className="h-10 px-3.5 sm:px-4 rounded-xl text-[13px] font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 nova-btn-primary active:scale-95"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>التطبيق</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
