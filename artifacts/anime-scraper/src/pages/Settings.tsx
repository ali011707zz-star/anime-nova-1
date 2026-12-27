import { API_BASE } from "@/lib/apiBase";
import { useState, useEffect } from "react";
import {
  Bell,
  BellOff,
  Check,
  Shield,
  LogOut,
  User,
  Trash2,
  ChevronLeft,
  Palette,
  X,
  CheckCircle2,
  Smartphone,
  ExternalLink,
  MessageCircle,
  AlertCircle,
  Send,
  Bug,
  Lightbulb,
  LayoutGrid,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/lib/auth-context";
import { AuthModal } from "@/pages/Auth";
import SEO from "@/components/SEO";
import { useWebPrefs } from "@/hooks/useWebPrefs";
import { WEB_THEMES, type WebThemeId } from "@/lib/webTheme.mjs";

const THEME_LIST: WebThemeId[] = ["dark", "vivid", "amoled", "light"];

function SwitchControl({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      dir="ltr"
      onClick={() => onChange(!on)}
      className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors"
      style={{
        backgroundColor: on ? "var(--accent-btn)" : "var(--bg-elevated)",
        borderColor: on ? "var(--accent-btn)" : "var(--border-strong)",
      }}
    >
      <span
        className="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform"
        style={{
          transform: on ? "translateX(22px)" : "translateX(3px)",
        }}
      />
    </button>
  );
}

function ConfirmModal({
  open,
  title,
  desc,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  desc: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[200] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
      dir="rtl"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-sm rounded-2xl border p-6 space-y-4 text-right shadow-2xl"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-base font-extrabold" style={{ color: "var(--text-main)" }}>
          {title}
        </h3>
        <p className="text-[13.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {desc}
        </p>
        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-10 px-4 rounded-xl border text-[13px] font-bold"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            إلغاء
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`h-10 px-4 rounded-xl text-[13px] font-bold text-white ${
              danger ? "bg-rose-600 hover:bg-rose-700" : "nova-btn-primary"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function ReportModal({
  open,
  onClose,
  userDisplayName,
}: {
  open: boolean;
  onClose: () => void;
  userDisplayName?: string;
}) {
  const [kind, setKind] = useState<"bug" | "suggestion" | "contact">("bug");
  const [name, setName] = useState(userDisplayName || "");
  const [contact, setContact] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState("");

  if (!open) return null;

  const submit = async () => {
    if (!message.trim()) {
      setErr("يرجى كتابة تفاصيل رسالتك أولاً.");
      return;
    }
    setSending(true);
    setErr("");
    try {
      const res = await fetch(`${API_BASE}/api/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: kind,
          name: name.trim() || "زائر الموقع",
          contact: contact.trim(),
          message: message.trim(),
          page: window.location.href,
        }),
      });
      if (!res.ok) throw new Error("failed");
      setSent(true);
      setTimeout(() => {
        setSent(false);
        setMessage("");
        onClose();
      }, 1500);
    } catch {
      setErr("تعذر إرسال الرسالة حالياً. يمكنك التواصل معنا عبر تيليجرام.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[200] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
      dir="rtl"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border p-6 space-y-4 text-right shadow-2xl"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-extrabold" style={{ color: "var(--text-main)" }}>
            تواصل معنا أو أبلغ عن مشكلة
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {sent ? (
          <div className="py-8 text-center space-y-2">
            <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
            <p className="font-bold text-sm" style={{ color: "var(--text-main)" }}>
              تم استلام رسالتك بنجاح — شكراً لك
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: "bug" as const, label: "مشكلة تقنية", icon: Bug },
                { id: "suggestion" as const, label: "اقتراح", icon: Lightbulb },
                { id: "contact" as const, label: "تواصل عام", icon: MessageCircle },
              ].map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setKind(id)}
                  className="py-2 px-2 rounded-xl border text-[12px] font-bold flex items-center justify-center gap-1.5"
                  style={{
                    backgroundColor: kind === id ? "var(--accent-soft)" : "var(--bg-surface)",
                    borderColor: kind === id ? "var(--accent-primary)" : "var(--border-subtle)",
                    color: kind === id ? "var(--accent-primary)" : "var(--text-secondary)",
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="space-y-2.5">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="اسمك (اختياري)"
                className="w-full h-10 px-3.5 rounded-xl border text-[13px] font-semibold outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              />
              <input
                type="text"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="حساب تيليجرام أو بريد للتواصل (اختياري)"
                className="w-full h-10 px-3.5 rounded-xl border text-[13px] font-semibold outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              />
              <textarea
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="اكتب التفاصيل هنا..."
                className="w-full p-3.5 rounded-xl border text-[13px] font-semibold outline-none resize-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              />
            </div>

            {err && <p className="text-xs font-bold text-rose-400">{err}</p>}

            <button
              type="button"
              onClick={submit}
              disabled={sending}
              className="w-full h-11 rounded-xl font-bold text-sm flex items-center justify-center gap-2 nova-btn-primary disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{sending ? "جارٍ الإرسال..." : "إرسال"}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function Settings() {
  const [, navigate] = useLocation();
  const { user, signOut } = useAuth();
  const { theme, setTheme, posterSize, setPosterSize } = useWebPrefs();

  const [notifs, setNotifs] = useState(
    () => localStorage.getItem("pref-notifs") !== "false",
  );
  const [toast, setToast] = useState("");
  const [showAuth, setShowAuth] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    desc: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void;
  }>({
    open: false,
    title: "",
    desc: "",
    confirmLabel: "تأكيد",
    onConfirm: () => {},
  });

  const [stats, setStats] = useState({ hist: 0, saved: 0, cacheKb: 0 });

  useEffect(() => {
    try {
      const h = JSON.parse(localStorage.getItem("watch-history") || "[]").length;
      const s = JSON.parse(localStorage.getItem("savedAnime") || "[]").length;
      let bytes = 0;
      for (const k in localStorage) {
        if (Object.prototype.hasOwnProperty.call(localStorage, k)) {
          bytes += (localStorage[k].length + k.length) * 2;
        }
      }
      setStats({ hist: h, saved: s, cacheKb: Math.round(bytes / 1024) });
    } catch {}
  }, []);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 2400);
  };

  const toggleNotifs = (val: boolean) => {
    setNotifs(val);
    localStorage.setItem("pref-notifs", String(val));
    notify(val ? "تم تفعيل تنبيهات الحلقات الجديدة" : "تم إيقاف تنبيهات الحلقات");
  };

  const closeConfirm = () => setConfirmState((p) => ({ ...p, open: false }));

  return (
    <main
      dir="rtl"
      className="min-h-screen pb-16"
      style={{ backgroundColor: "var(--bg-base)", color: "var(--text-main)" }}
    >
      <SEO title="الإعدادات والمظهر | انمي نوفا" path="/settings" noIndex />

      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: -14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -14 }}
            className="fixed top-20 left-1/2 -translate-x-1/2 z-[150] px-4 py-2.5 rounded-xl border shadow-xl text-[13px] font-bold flex items-center gap-2"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--accent-primary)",
              color: "var(--text-main)",
            }}
          >
            <Check className="w-4 h-4" style={{ color: "var(--accent-primary)" }} />
            <span>{toast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="max-w-[780px] mx-auto px-4 sm:px-6 pt-6 space-y-6">
        <div>
          <h1 className="text-2xl font-extrabold" style={{ color: "var(--text-main)" }}>
            الإعدادات والمظهر
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--text-muted)" }}>
            خصّص المظهر وحجم الأغلفة وتفضيلات حسابك بكل بساطة
          </p>
        </div>

        {/* 1. Account Card */}
        <section
          className="rounded-2xl border p-5 flex items-center justify-between gap-4"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 overflow-hidden"
              style={{
                backgroundColor: user ? "var(--accent-btn)" : "var(--bg-elevated)",
                color: user ? "var(--accent-btn-text)" : "var(--text-muted)",
              }}
            >
              {user?.profileImageUrl ? (
                <img src={user.profileImageUrl} alt="" className="w-full h-full object-cover" />
              ) : (
                <User className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[15px] font-extrabold truncate" style={{ color: "var(--text-main)" }}>
                {user ? user.displayName || user.email?.split("@")[0] : "تسجيل الدخول"}
              </p>
              <p className="text-[12.5px] truncate" style={{ color: "var(--text-muted)" }}>
                {user
                  ? user.email || "حسابك متصل وجاهز للمزامنة"
                  : "احفظ قائمتك وسجل مشاهدتك عبر أجهزتك"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {user ? (
              <>
                <Link
                  href="/profile"
                  className="h-10 px-4 rounded-xl border text-[13px] font-bold inline-flex items-center"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-main)",
                  }}
                >
                  ملفي
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    signOut();
                    notify("تم تسجيل الخروج");
                  }}
                  aria-label="تسجيل الخروج"
                  className="h-10 w-10 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400 flex items-center justify-center"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowAuth(true)}
                className="h-10 px-5 rounded-xl text-[13px] font-bold nova-btn-primary"
              >
                دخول
              </button>
            )}
          </div>
        </section>

        {/* 2. Theme Selector (Unified 4 themes matching Mobile App) */}
        <section
          className="rounded-2xl border p-5 space-y-4"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2.5">
            <Palette className="w-5 h-5" style={{ color: "var(--accent-primary)" }} />
            <div>
              <h2 className="text-[15px] font-extrabold" style={{ color: "var(--text-main)" }}>
                مظهر الموقع
              </h2>
              <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                اختر الألوان الأنسب لراحة عينيك في جميع الصفحات
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {THEME_LIST.map((id) => {
              const spec = WEB_THEMES[id];
              const active = theme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTheme(id);
                    notify(`تم التبديل إلى مظهر ${spec.label}`);
                  }}
                  className="p-3.5 rounded-xl border text-right flex items-center justify-between gap-3 transition-colors"
                  style={{
                    backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                    borderColor: active ? "var(--accent-primary)" : "var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="w-9 h-9 rounded-lg border shrink-0 flex items-center justify-center"
                      style={{
                        backgroundColor: spec.swatch,
                        borderColor: "var(--border-strong)",
                      }}
                    >
                      <span
                        className="w-3.5 h-3.5 rounded-full"
                        style={{ backgroundColor: spec.accentSwatch }}
                      />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-bold truncate" style={{ color: "var(--text-main)" }}>
                        {spec.label}
                      </p>
                      <p className="text-[11.5px] truncate" style={{ color: "var(--text-muted)" }}>
                        {spec.desc}
                      </p>
                    </div>
                  </div>
                  {active && (
                    <Check
                      className="w-4 h-4 shrink-0"
                      style={{ color: "var(--accent-primary)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Poster Display Size */}
        <section
          className="rounded-2xl border p-5 space-y-4"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2.5">
            <LayoutGrid className="w-5 h-5" style={{ color: "var(--accent-primary)" }} />
            <div>
              <h2 className="text-[15px] font-extrabold" style={{ color: "var(--text-main)" }}>
                حجم عرض الأغلفة (البوسترات)
              </h2>
              <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                تحكّم بحجم البطاقات في الرئيسية وصفحات التصفح والبحث
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {[
              {
                id: "normal" as const,
                title: "متوسط (افتراضي)",
                sub: "6 أعمدة للكمبيوتر · 3 للهاتف",
              },
              {
                id: "large" as const,
                title: "كبير وواضح",
                sub: "4 أعمدة للكمبيوتر · عمودين للهاتف",
              },
            ].map((opt) => {
              const active = posterSize === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setPosterSize(opt.id);
                    notify(`تم ضبط حجم الأغلفة: ${opt.title}`);
                  }}
                  className="p-3.5 rounded-xl border text-right flex items-center justify-between gap-2"
                  style={{
                    backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                    borderColor: active ? "var(--accent-primary)" : "var(--border-subtle)",
                  }}
                >
                  <div>
                    <p className="text-[13.5px] font-bold" style={{ color: "var(--text-main)" }}>
                      {opt.title}
                    </p>
                    <p className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                      {opt.sub}
                    </p>
                  </div>
                  {active && (
                    <Check
                      className="w-4 h-4 shrink-0"
                      style={{ color: "var(--accent-primary)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* 4. Notifications — RTL-safe flex-between with zero overlap */}
        <section
          className="rounded-2xl border p-5 flex items-center justify-between gap-4"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent-primary)",
              }}
            >
              {notifs ? <Bell className="w-5 h-5" /> : <BellOff className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <p className="text-[14px] font-bold" style={{ color: "var(--text-main)" }}>
                إشعارات الحلقات الجديدة
              </p>
              <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                {notifs ? "مفعّلة — تنبيه عند صدور حلقات جديدة" : "متوقفة حالياً"}
              </p>
            </div>
          </div>

          <SwitchControl
            on={notifs}
            onChange={toggleNotifs}
            label="تفعيل إشعارات الحلقات الجديدة"
          />
        </section>

        {/* 5. Support & App */}
        <section
          className="rounded-2xl border divide-y overflow-hidden"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <button
            type="button"
            onClick={() => navigate("/app")}
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-right hover:opacity-90"
          >
            <div className="flex items-center gap-3">
              <Smartphone className="w-5 h-5 shrink-0" style={{ color: "var(--accent-primary)" }} />
              <div>
                <p className="text-[14px] font-bold" style={{ color: "var(--text-main)" }}>
                  تحميل تطبيق انمي نوفا الرسمي
                </p>
                <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                  يتضمن المانجا والمانهوا وجميع أقسام الكرتون وسبيستون
                </p>
              </div>
            </div>
            <ChevronLeft className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
          </button>

          <button
            type="button"
            onClick={() => setShowReport(true)}
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-right hover:opacity-90"
          >
            <div className="flex items-center gap-3">
              <AlertCircle className="w-5 h-5 shrink-0" style={{ color: "var(--accent-primary)" }} />
              <div>
                <p className="text-[14px] font-bold" style={{ color: "var(--text-main)" }}>
                  الإبلاغ عن مشكلة أو اقتراح
                </p>
                <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                  أرسل ملاحظتك مباشرة لفريق التطوير
                </p>
              </div>
            </div>
            <ChevronLeft className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
          </button>

          <a
            href="https://t.me/Anime_NOVA_0"
            target="_blank"
            rel="noreferrer"
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-right hover:opacity-90"
          >
            <div className="flex items-center gap-3">
              <MessageCircle className="w-5 h-5 shrink-0" style={{ color: "var(--accent-primary)" }} />
              <div>
                <p className="text-[14px] font-bold" style={{ color: "var(--text-main)" }}>
                  قناتنا الرسمية على تيليجرام
                </p>
                <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                  تابع التحديثات وأحدث الأخبار مباشرة
                </p>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
          </a>
        </section>

        {/* 6. Local Data & Storage */}
        <section
          className="rounded-2xl border divide-y overflow-hidden"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <button
            type="button"
            onClick={() =>
              setConfirmState({
                open: true,
                title: "مسح سجل المشاهدة",
                desc: `سيتم حذف ${stats.hist} عنصر من سجل المشاهدة المحفوظ على هذا المتصفح.`,
                confirmLabel: "مسح السجل",
                danger: true,
                onConfirm: () => {
                  localStorage.removeItem("watch-history");
                  localStorage.removeItem("anim-watch-history");
                  setStats((p) => ({ ...p, hist: 0 }));
                  closeConfirm();
                  notify("تم مسح سجل المشاهدة");
                },
              })
            }
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-right hover:opacity-90"
          >
            <div className="flex items-center gap-3">
              <Trash2 className="w-4 h-4 text-rose-400 shrink-0" />
              <div>
                <p className="text-[14px] font-bold" style={{ color: "var(--text-main)" }}>
                  مسح سجل المشاهدة
                </p>
                <p className="text-[12px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                  {stats.hist} حلقة محفوظة محلياً
                </p>
              </div>
            </div>
            <ChevronLeft className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
          </button>

          <button
            type="button"
            onClick={() =>
              setConfirmState({
                open: true,
                title: "مسح قائمة المحفوظات",
                desc: `سيتم حذف ${stats.saved} أنمي محفوظ من قائمتك المحلية.`,
                confirmLabel: "مسح المحفوظات",
                danger: true,
                onConfirm: () => {
                  localStorage.removeItem("savedAnime");
                  setStats((p) => ({ ...p, saved: 0 }));
                  closeConfirm();
                  notify("تم مسح قائمة المحفوظات");
                },
              })
            }
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-right hover:opacity-90"
          >
            <div className="flex items-center gap-3">
              <Trash2 className="w-4 h-4 text-rose-400 shrink-0" />
              <div>
                <p className="text-[14px] font-bold" style={{ color: "var(--text-main)" }}>
                  مسح قائمة المحفوظات
                </p>
                <p className="text-[12px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                  {stats.saved} أنمي محفوظ محلياً
                </p>
              </div>
            </div>
            <ChevronLeft className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
          </button>
        </section>

        {/* Quiet Disclaimer */}
        <section
          className="rounded-2xl border p-5 flex items-start gap-3"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <Shield className="w-5 h-5 shrink-0 mt-0.5" style={{ color: "var(--text-muted)" }} />
          <div className="space-y-1">
            <p className="text-[13px] font-bold" style={{ color: "var(--text-secondary)" }}>
              إخلاء المسؤولية
            </p>
            <p className="text-[12px] leading-6" style={{ color: "var(--text-muted)" }}>
              لا يقوم الموقع باستضافة أو رفع أي ملفات فيديو على خوادمه؛ جميع المصادر خارجية ومتاحة للعامة، والحقوق محفوظة لأصحابها الأصليين.
            </p>
          </div>
        </section>
      </div>

      <ConfirmModal
        open={confirmState.open}
        title={confirmState.title}
        desc={confirmState.desc}
        confirmLabel={confirmState.confirmLabel}
        danger={confirmState.danger}
        onConfirm={confirmState.onConfirm}
        onCancel={closeConfirm}
      />
      <AnimatePresence>
        {showAuth && <AuthModal onClose={() => setShowAuth(false)} />}
      </AnimatePresence>
      <ReportModal
        open={showReport}
        onClose={() => setShowReport(false)}
        userDisplayName={user?.displayName || undefined}
      />
    </main>
  );
}
