import { Link, useLocation } from "wouter";
import { Send, Smartphone } from "lucide-react";

const HIDE_FOOTER_ON = ["/watch", "/comments", "/auth", "/tv", "/film"];

export function Footer() {
  const [location] = useLocation();
  if (HIDE_FOOTER_ON.some((p) => location.startsWith(p))) return null;

  return (
    <footer
      dir="rtl"
      className="border-t mt-14 pb-20 md:pb-8"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="nova-container py-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="space-y-2 max-w-md">
          <div className="flex items-center gap-2" dir="ltr">
            <span
              className="w-1 h-5 rounded-full"
              style={{ backgroundColor: "var(--accent-primary)" }}
            />
            <span className="text-[16px] font-extrabold tracking-wide">
              <span style={{ color: "var(--text-main)" }}>ANIME </span>
              <span style={{ color: "var(--accent-primary)" }}>NOVA</span>
            </span>
          </div>
          <p className="text-[13px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
            منصة عربية لمشاهدة الأنمي المترجم بجودة عالية وتجربة مريحة، بينما تتوفر المانجا والمانهوا وجميع أقسام الكرتون وسبيستون حصرياً داخل التطبيق الرسمي.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 text-[13px] font-semibold">
          <Link href="/" className="hover:underline" style={{ color: "var(--text-secondary)" }}>
            الرئيسية
          </Link>
          <Link href="/browse" className="hover:underline" style={{ color: "var(--text-secondary)" }}>
            تصفح الأنمي
          </Link>
          <Link href="/schedule" className="hover:underline" style={{ color: "var(--text-secondary)" }}>
            جدول المواعيد
          </Link>
          <Link href="/manga" className="hover:underline" style={{ color: "var(--text-secondary)" }}>
            المانجا (للتطبيق)
          </Link>
          <Link href="/cartoon" className="hover:underline" style={{ color: "var(--text-secondary)" }}>
            الكرتون (للتطبيق)
          </Link>
          <Link href="/settings" className="hover:underline" style={{ color: "var(--text-secondary)" }}>
            الإعدادات
          </Link>
          <Link
            href="/app"
            className="inline-flex items-center gap-1.5 font-bold hover:underline"
            style={{ color: "var(--accent-primary)" }}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>تحميل التطبيق</span>
          </Link>
          <a
            href="https://t.me/Anime_NOVA_0"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 font-bold hover:underline"
            style={{ color: "var(--text-secondary)" }}
          >
            <Send className="w-3.5 h-3.5" />
            <span>تيليجرام</span>
          </a>
        </div>
      </div>

      <div
        className="border-t"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="nova-container py-3.5 flex flex-col sm:flex-row items-center justify-between gap-2 text-[12px]"
          style={{ color: "var(--text-muted)" }}
        >
          <span>© {new Date().getFullYear()} Anime NOVA — جميع الحقوق محفوظة</span>
          <span>لا يستضيف الموقع أي ملفات فيديو على خوادمه</span>
        </div>
      </div>
    </footer>
  );
}
