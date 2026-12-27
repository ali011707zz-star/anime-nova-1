import { Link, useLocation } from "wouter";
import { Home, Compass, Tv, Search, Bookmark } from "lucide-react";

const navItems = [
  { icon: Home, label: "الرئيسية", href: "/" },
  { icon: Compass, label: "تصفح", href: "/browse" },
  { icon: Tv, label: "الكرتون", href: "/cartoon" },
  { icon: Search, label: "البحث", href: "/search" },
  { icon: Bookmark, label: "قائمتي", href: "/library" },
];

const HIDE_ON = ["/watch", "/comments", "/app", "/download", "/film", "/auth", "/tv"];

export function BottomNav() {
  const [location] = useLocation();
  if (HIDE_ON.some((p) => location.startsWith(p))) return null;

  return (
    <nav
      aria-label="التنقل السفلي"
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 border-t backdrop-blur-xl"
      style={{
        backgroundColor: "var(--header-bg)",
        borderColor: "var(--border-subtle)",
      }}
      dir="rtl"
    >
      <div className="h-[60px] grid grid-cols-5 items-center px-1">
        {navItems.map((item) => {
          const isActive =
            item.href === "/"
              ? location === "/" || location === ""
              : item.href === "/cartoon"
                ? location.startsWith("/cartoon") ||
                  location.startsWith("/spacetoon") ||
                  location.startsWith("/animation") ||
                  location.startsWith("/dubbed") ||
                  location.startsWith("/aw-dubbed") ||
                  location.startsWith("/stardima")
                : location.startsWith(item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className="relative flex flex-col items-center justify-center min-h-[48px] select-none"
            >
              {isActive && (
                <span
                  className="absolute top-0 w-7 h-[2.5px] rounded-full"
                  style={{ backgroundColor: "var(--accent-primary)" }}
                />
              )}
              <Icon
                className="w-[21px] h-[21px]"
                style={{
                  color: isActive ? "var(--accent-primary)" : "var(--text-muted)",
                }}
                strokeWidth={isActive ? 2.3 : 1.8}
              />
              <span
                className="mt-1 text-[11px] font-bold leading-none whitespace-nowrap"
                style={{
                  color: isActive ? "var(--accent-primary)" : "var(--text-muted)",
                }}
              >
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
