import { Link } from "wouter";
import { BookOpen, Download, Home, Smartphone } from "lucide-react";
import SEO from "@/components/SEO";

/**
 * المانجا والمانهوا حصرياً في تطبيق Anime Nova — لا تعمل على الويب.
 * كل مسارات /manga القديمة (القائمة/التفاصيل/الفصول) تعرض هذه الرسالة
 * بدل أي محتوى مانجا، مع زر تحميل التطبيق.
 */
export default function MangaAppOnly() {
  return (
    <div
      dir="rtl"
      className="min-h-screen w-full flex items-center justify-center bg-[#0b0f1a] px-4 py-10"
    >
      <SEO
        title="المانجا والمانهوا حصرياً في تطبيق انمي نوفا"
        description="المانجا والمانهوا في انمي نوفا (Anime Nova) حصرياً داخل التطبيق للأندرويد والتلفاز، وليست متاحة على موقع الويب. حمّل التطبيق الرسمي لقراءة الفصول."
        path="/manga"
        noIndex
      />
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-white/[0.04] p-8 text-center shadow-2xl">
        <BookOpen className="mx-auto h-12 w-12 text-emerald-400" />
        <h1 className="mt-4 text-2xl font-black text-white leading-snug">
          المانجا والمانهوا حصرياً في التطبيق
        </h1>
        <p className="mt-3 text-sm leading-7 text-white/60">
          قسم المانجا والمانهوا في انمي نوفا متاح فقط داخل تطبيق Anime Nova
          للأندرويد والتلفاز، وليس على موقع الويب. حمّل التطبيق الرسمي
          لقراءة الفصول المترجمة والمانهوا الملونة.
        </p>
        <a
          href="/Anime-Nova.apk?v=1.0.15"
          className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-emerald-600 to-emerald-500 px-6 text-sm font-black text-white shadow-md shadow-emerald-900/30 transition hover:brightness-110"
        >
          <Download className="h-4 w-4" />
          تحميل تطبيق انمي نوفا (1.0.15)
        </a>
        <Link
          href="/app"
          className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-6 text-sm font-black text-white transition hover:bg-white/10"
        >
          <Smartphone className="h-4 w-4" />
          صفحة تحميل التطبيق والتلفاز
        </Link>
        <Link
          href="/"
          className="mt-3 inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-bold text-white/60 transition hover:text-white"
        >
          <Home className="h-4 w-4" />
          العودة إلى الرئيسية
        </Link>
      </div>
    </div>
  );
}
