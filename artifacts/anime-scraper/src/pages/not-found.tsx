import { Link } from "wouter";
import { AlertCircle, Home } from "lucide-react";

export default function NotFound() {
  return (
    <div
      dir="rtl"
      className="min-h-screen w-full flex items-center justify-center bg-[#0b0f1a] px-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-white/[0.04] p-8 text-center shadow-2xl">
        <AlertCircle className="mx-auto h-12 w-12 text-red-400" />
        <h1 className="mt-4 text-2xl font-black text-white">
          404 — الصفحة غير موجودة
        </h1>
        <p className="mt-3 text-sm leading-7 text-white/60">
          يبدو أن الرابط الذي فتحته غير صحيح أو أن الصفحة نُقلت. ارجع إلى
          الرئيسية وتصفح الأنمي والمانجا والمدبلج من هناك.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-violet-700 to-violet-500 px-6 text-sm font-black text-white shadow-md shadow-violet-900/30 transition hover:brightness-110"
        >
          <Home className="h-4 w-4" />
          العودة إلى الرئيسية
        </Link>
      </div>
    </div>
  );
}
