import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Menu, Search, Download, User, Send, X, Palette, Check, LayoutGrid, SlidersHorizontal } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { useWebPrefs } from "@/hooks/useWebPrefs";
import { WEB_THEMES } from "@/lib/webTheme.mjs";
const WEB_THEME_LIST = Object.values(WEB_THEMES);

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
  const { theme, setTheme, posterSize, setPosterSize } = useWebPrefs();
  const [prefsOpen, setPrefsOpen] = useState(false);
  const prefsRef = useRef<HTMLDivElement>(null);

  const [showTg, setShowTg] = useState(() => {
    try {
      return sessionStorage.getItem("tg-bar-dismissed") !== "1";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (!prefsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (prefsRef.current && !prefsRef.current.contains(e.target as Node)) {
        setPrefsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPrefsOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [prefsOpen]);

  const dismissTg = () => {
    setShowTg(false);
    try {
      sessionStorage.setItem("tg-bar-dismissed", "1");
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
      className="sticky top-0 z-50 border-b"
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

      <div className="nova-container h-14 md:h-16 flex items-center justify-between gap-3 md:gap-8">
        {/* Zone 1: Brand + Mobile Menu Trigger */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onMenuClick}
            aria-label="القائمة الجانبية"
            className="w-10 h-10 rounded-xl flex items-center justify-center border hover:opacity-90"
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
                className="relative py-2 text-[14px] font-bold whitespace-nowrap shrink-0"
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

        {/* Zone 3: Search + Quick Theme/Poster Switcher + Account + App CTA */}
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

          {/* 1-tap Theme & Poster Size Quick Switcher */}
          <div className="relative" ref={prefsRef}>
            <button
              type="button"
              onClick={() => setPrefsOpen((v) => !v)}
              aria-label="تغيير المظهر وحجم الأغلفة"
              aria-expanded={prefsOpen}
              className="h-10 w-10 sm:w-auto sm:px-3 rounded-xl border flex items-center justify-center gap-1.5 text-[12.5px] font-bold hover:opacity-90"
              style={{
                backgroundColor: prefsOpen ? "var(--accent-soft)" : "var(--bg-card)",
                borderColor: prefsOpen ? "var(--accent-primary)" : "var(--border-subtle)",
                color: prefsOpen ? "var(--accent-primary)" : "var(--text-secondary)",
              }}
            >
              <Palette className="w-4 h-4 shrink-0" />
              <span className="hidden xl:inline whitespace-nowrap">المظهر</span>
            </button>

            {prefsOpen && (
              <div
                className="absolute left-0 mt-2 w-[272px] rounded-2xl border p-3.5 shadow-2xl space-y-3.5 z-50"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
                dir="rtl"
              >
                <div>
                  <p
                    className="text-[11.5px] font-extrabold mb-2 px-0.5"
                    style={{ color: "var(--text-muted)" }}
                  >
                    المظهر والألوان
                  </p>
                  <div className="grid grid-cols-1 gap-1.5">
                    {WEB_THEME_LIST.map((opt) => {
                      const active = theme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTheme(opt.id)}
                          className="w-full px-2.5 py-2 rounded-xl border flex items-center justify-between gap-2 text-right"
                          style={{
                            backgroundColor: active ? "var(--accent-soft)" : "var(--bg-card)",
                            borderColor: active ? "var(--accent-primary)" : "var(--border-subtle)",
                            color: "var(--text-main)",
                          }}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-4 h-4 rounded-full border shrink-0"
                              style={{
                                background: `linear-gradient(135deg, ${opt.swatch} 50%, ${opt.accentSwatch} 50%)`,
                                borderColor: "var(--border-strong)",
                              }}
                            />
                            <span className="text-[12.5px] font-bold truncate">{opt.label}</span>
                          </span>
                          {active && (
                            <Check className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent-primary)" }} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
                  <p
                    className="text-[11.5px] font-extrabold mb-2 px-0.5 flex items-center gap-1.5"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    <span>حجم عرض الأغلفة</span>
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "normal", label: "متوسط" },
                        { id: "large", label: "كبير" },
                      ] as const
                    ).map((opt) => {
                      const active = posterSize === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPosterSize(opt.id)}
                          className="py-2 rounded-xl border text-[12.5px] font-bold"
                          style={{
                            backgroundColor: active ? "var(--accent-btn)" : "var(--bg-card)",
                            borderColor: active ? "var(--accent-btn)" : "var(--border-subtle)",
                            color: active ? "var(--accent-btn-text)" : "var(--text-secondary)",
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <Link
                  href="/settings"
                  onClick={() => setPrefsOpen(false)}
                  className="w-full py-2 px-3 rounded-xl border flex items-center justify-center gap-1.5 text-[12px] font-bold"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>كل الإعدادات</span>
                </Link>
              </div>
            )}
          </div>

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
            className="h-10 px-3.5 sm:px-4 rounded-xl text-[13px] font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 nova-btn-primary"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>التطبيق</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
