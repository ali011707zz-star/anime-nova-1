import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import {
  Home,
  Compass,
  Search,
  Calendar,
  BookOpen,
  Tv,
  Heart,
  History,
  Settings,
  User,
  Download,
  X,
  ChevronLeft,
  Flame,
} from "lucide-react";
import { useAuth } from "@/lib/auth-context";

interface SidebarProps {
  open: boolean;
  onClose: () => void;
}

interface MenuItem {
  icon: typeof Home;
  label: string;
  route: string;
  tag?: string;
  badge?: number;
}

export function Sidebar({ open, onClose }: SidebarProps) {
  const [location, navigate] = useLocation();
  const { user } = useAuth();
  const [favCount, setFavCount] = useState(0);
  const [watchCount, setWatchCount] = useState(0);

  useEffect(() => {
    if (!open) return;
    try {
      const saved = JSON.parse(localStorage.getItem("savedAnime") || "[]");
      setFavCount(Array.isArray(saved) ? saved.length : 0);
    } catch {
      setFavCount(0);
    }
    try {
      const hist = JSON.parse(localStorage.getItem("watch-history") || "[]");
      setWatchCount(Array.isArray(hist) ? hist.length : 0);
    } catch {
      setWatchCount(0);
    }
  }, [open]);

  const go = (route: string) => {
    onClose();
    navigate(route);
  };

  const mainItems: MenuItem[] = [
    { icon: Home, label: "الرئيسية", route: "/" },
    { icon: Compass, label: "تصفح الأنمي", route: "/browse" },
    { icon: Search, label: "البحث السريع", route: "/search" },
    { icon: Flame, label: "أحدث الحلقات", route: "/latest" },
    { icon: Calendar, label: "جدول المواعيد", route: "/schedule" },
  ];

  const appExclusiveItems: MenuItem[] = [
    { icon: BookOpen, label: "المانجا والمانهوا", route: "/manga", tag: "للتطبيق" },
    { icon: Tv, label: "الكرتون وسبيستون والأنيميشن", route: "/cartoon", tag: "للتطبيق" },
  ];

  const renderItem = (item: MenuItem) => {
    const Icon = item.icon;
    const active = item.route === "/" ? location === "/" : location.startsWith(item.route.split("?")[0]);
    return (
      <button
        key={item.route + item.label}
        type="button"
        onClick={() => go(item.route)}
        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-right transition-colors"
        style={{
          backgroundColor: active ? "var(--accent-soft)" : "transparent",
          color: active ? "var(--accent-primary)" : "var(--text-main)",
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <Icon className="w-[18px] h-[18px] shrink-0" />
          <span className="text-[14px] font-bold truncate">{item.label}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {item.tag && (
            <span
              className="text-[11px] font-bold"
              style={{ color: "var(--accent-primary)" }}
            >
              {item.tag}
            </span>
          )}
          {item.badge != null && item.badge > 0 && (
            <span
              className="text-[12px] font-bold tabular-nums"
              style={{ color: "var(--text-muted)" }}
            >
              {item.badge}
            </span>
          )}
          <ChevronLeft className="w-4 h-4 opacity-50" />
        </div>
      </button>
    );
  };

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-xs z-[200]"
          />
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
            className="fixed top-0 right-0 bottom-0 w-[84%] max-w-[320px] z-[201] flex flex-col overflow-hidden border-l shadow-2xl"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
            dir="rtl"
          >
            {/* Header */}
            <div
              className="flex items-center justify-between px-4 py-4 border-b shrink-0"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div className="flex items-center gap-2" dir="ltr">
                <span
                  className="w-1 h-6 rounded-full"
                  style={{ backgroundColor: "var(--accent-primary)" }}
                />
                <span className="text-[17px] font-extrabold tracking-wide">
                  <span style={{ color: "var(--text-main)" }}>ANIME </span>
                  <span style={{ color: "var(--accent-primary)" }}>NOVA</span>
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="إغلاق القائمة"
                className="w-10 h-10 rounded-xl border flex items-center justify-center"
                style={{
                  backgroundColor: "var(--bg-card)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Account Card */}
            <button
              type="button"
              onClick={() => go(user ? "/profile" : "/auth")}
              className="mx-3.5 mt-3.5 p-3 rounded-xl border flex items-center justify-between gap-2.5 text-right"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 overflow-hidden"
                  style={{
                    backgroundColor: user ? "var(--accent-btn)" : "var(--bg-elevated)",
                    color: user ? "var(--accent-btn-text)" : "var(--text-muted)",
                  }}
                >
                  {user?.profileImageUrl ? (
                    <img src={user.profileImageUrl} alt="" className="w-full h-full object-cover" />
                  ) : user ? (
                    <span className="font-bold text-sm">
                      {(user.displayName || user.email || "U")[0].toUpperCase()}
                    </span>
                  ) : (
                    <User className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-[13px] font-bold truncate" style={{ color: "var(--text-main)" }}>
                    {user ? user.displayName || user.email?.split("@")[0] : "تسجيل الدخول"}
                  </p>
                  <p className="text-[11px] truncate" style={{ color: "var(--text-muted)" }}>
                    {user ? "عرض الملف الشخصي" : "احفظ قائمتك وسجلك عبر الأجهزة"}
                  </p>
                </div>
              </div>
              <ChevronLeft className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
            </button>

            {/* Links */}
            <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1 nova-scrollbar-hide">
              {mainItems.map(renderItem)}

              <div className="my-3 h-px mx-2" style={{ backgroundColor: "var(--border-subtle)" }} />
              <p className="px-3.5 pb-1 text-[11px] font-bold" style={{ color: "var(--text-muted)" }}>
                حصري في التطبيق
              </p>
              {appExclusiveItems.map(renderItem)}

              <div className="my-3 h-px mx-2" style={{ backgroundColor: "var(--border-subtle)" }} />
              <p className="px-3.5 pb-1 text-[11px] font-bold" style={{ color: "var(--text-muted)" }}>
                مكتبتي وإعداداتي
              </p>
              {renderItem({ icon: Heart, label: "قائمتي والمحفوظات", route: "/library", badge: favCount })}
              {renderItem({ icon: History, label: "سجل المشاهدة", route: "/library?tab=history", badge: watchCount })}
              {renderItem({ icon: Settings, label: "الإعدادات والمظهر", route: "/settings" })}
            </div>

            {/* Bottom App CTA */}
            <div className="p-3.5 border-t shrink-0" style={{ borderColor: "var(--border-subtle)" }}>
              <button
                type="button"
                onClick={() => go("/app")}
                className="w-full h-11 rounded-xl font-bold text-[13px] flex items-center justify-center gap-2 nova-btn-primary"
              >
                <Download className="w-4 h-4" />
                <span>تحميل التطبيق للأندرويد و TV</span>
              </button>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
