import SEO from "@/components/SEO";
import React from "react";
import {
  Download, Tv, Smartphone, WifiOff, ListVideo, Subtitles,
  Clapperboard, Drama, Globe, Sparkles, Play, Server, History, ShieldCheck,
} from "lucide-react";

const FILM_VERSION = "1.1.1";
const FILM_APK_URL = `/nova-film.apk?v=${FILM_VERSION}`;
// كود Downloader الخاص بنوفا فيلم، أنشأه المالك ويوجّه إلى nova-film.apk
const FILM_DOWNLOADER_CODE = "8820433";

const SECTIONS = [
  { icon: Clapperboard, title: "أفلام", desc: "أحدث الأفلام العالمية بجودات متعددة", grad: "from-violet-600 to-fuchsia-600" },
  { icon: Drama, title: "دراما كورية", desc: "مسلسلات كورية بترجمة عربية", grad: "from-pink-600 to-rose-500" },
  { icon: Globe, title: "دراما تركية", desc: "أشهر المسلسلات التركية مترجمة", grad: "from-sky-600 to-cyan-500" },
  { icon: Sparkles, title: "دراما عربية", desc: "مسلسلات عربية ومصرية وخليجية", grad: "from-amber-500 to-orange-600" },
  { icon: Play, title: "أنيميشن", desc: "أفلام ومسلسلات أنيميشن للعائلة", grad: "from-emerald-500 to-teal-600" },
];

const FEATURES = [
  { icon: Subtitles, title: "ترجمة عربية", desc: "ترجمة عربية للدراما والأفلام والأنيميشن" },
  { icon: Server, title: "سيرفرات متعددة", desc: "بدائل كثيرة لكل عمل وجودات حتى FHD" },
  { icon: WifiOff, title: "تنزيل دون اتصال", desc: "نزّل الحلقات والأفلام وشاهدها بلا إنترنت" },
  { icon: ListVideo, title: "قوائمك الخاصة", desc: "أنشئ قوائمك ورتّب أعمالك المفضلة" },
  { icon: History, title: "متابعة المشاهدة", desc: "تابع من حيث توقفت على أي جهاز" },
  { icon: Tv, title: "هاتف وتلفاز", desc: "واجهة مهيأة للهاتف وAndroid TV بالريموت" },
];

export default function DownloadFilm() {
  return (
    <div dir="rtl" className="min-h-screen overflow-x-hidden bg-[#0B0714] font-['Cairo'] text-white">
      <SEO
        title="تحميل تطبيق نوفا فيلم APK للأندرويد و TV | Nova Film"
        description="حمّل تطبيق نوفا فيلم الرسمي (Nova Film APK v1.1.1) للأندرويد وAndroid TV لمشاهدة الأفلام والدراما الكورية والتركية والعربية والأنيميشن بترجمة عربية."
        imageAlt="تحميل تطبيق نوفا فيلم Nova Film APK الرسمي للأندرويد و Android TV"
        path="/film"
      />

      {/* خلفية متدرجة */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[560px] bg-[radial-gradient(60%_60%_at_80%_0%,rgba(168,85,247,0.45),transparent_70%),radial-gradient(50%_50%_at_10%_10%,rgba(236,72,153,0.35),transparent_70%),linear-gradient(180deg,#1B0F33_0%,#0B0714_100%)]" />

      <main className="relative mx-auto w-full max-w-5xl px-4 pb-16 pt-10 sm:px-6">
        {/* الهوية */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/nova-film-icon.png" alt="شعار نوفا فيلم" className="h-12 w-12 rounded-2xl shadow-lg shadow-violet-900/50" />
            <div className="text-right">
              <p className="text-lg font-black leading-5">نوفا فيلم</p>
              <p dir="ltr" className="text-left text-xs font-bold tracking-widest text-violet-300">NOVA FILM</p>
            </div>
          </div>
          <span className="rounded-full border border-violet-400/40 bg-violet-500/15 px-3 py-1 text-xs font-bold text-violet-200">
            الإصدار <span dir="ltr">{FILM_VERSION}</span>
          </span>
        </header>

        {/* البطل */}
        <section className="mt-10 text-center">
          <img src="/nova-film-icon.png" alt="" className="mx-auto h-24 w-24 rounded-[28px] shadow-2xl shadow-violet-900/60 ring-1 ring-white/20" />
          <h1 className="mx-auto mt-6 max-w-2xl text-3xl font-black leading-snug sm:text-5xl sm:leading-tight">
            أفلام ودراما وأنيميشن
            <span className="block bg-gradient-to-l from-violet-300 via-fuchsia-300 to-pink-300 bg-clip-text text-transparent">
              في تطبيق واحد
            </span>
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-base leading-8 text-zinc-300">
            شاهد الأفلام والدراما الكورية والتركية والعربية والأنيميشن بترجمة عربية،
            بسيرفرات متعددة وتنزيل للمشاهدة دون اتصال، على هاتفك وتلفازك.
          </p>

          <a
            href={FILM_APK_URL}
            className="mt-8 inline-flex w-full max-w-sm items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-violet-600 to-fuchsia-600 px-8 py-4 text-lg font-black text-white shadow-xl shadow-violet-900/50 transition hover:brightness-110 active:scale-[0.98]"
          >
            <Download size={24} />
            تحميل التطبيق — <span dir="ltr">{FILM_VERSION}</span>
          </a>
          <p className="mt-3 flex items-center justify-center gap-1 text-sm text-zinc-400">
            <ShieldCheck size={16} className="text-emerald-400" />
            أندرويد وAndroid TV · ملف APK مباشر من الموقع الرسمي
          </p>
        </section>

        {/* الأقسام */}
        <section className="mt-14">
          <h2 className="text-center text-2xl font-black">ماذا تشاهد في نوفا فيلم؟</h2>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {SECTIONS.map(({ icon: Icon, title, desc, grad }) => (
              <div key={title} className={`rounded-3xl bg-gradient-to-b ${grad} p-[1px] shadow-lg`}>
                <div className="flex h-full flex-col rounded-[23px] bg-[#140B26]/95 p-4">
                  <span className={`mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br ${grad}`}>
                    <Icon size={22} />
                  </span>
                  <h3 className="font-black">{title}</h3>
                  <p className="mt-1 text-xs leading-5 text-zinc-400">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* المزايا */}
        <section className="mt-14">
          <h2 className="text-center text-2xl font-black">مزايا التطبيق</h2>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, desc }) => (
              <div key={title} className="flex gap-3 rounded-3xl border border-white/10 bg-white/[0.04] p-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-violet-500/20 text-violet-300">
                  <Icon size={22} />
                </span>
                <div>
                  <h3 className="font-black">{title}</h3>
                  <p className="mt-0.5 text-sm leading-6 text-zinc-400">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* خطوات التثبيت */}
        <section className="mt-14 grid gap-4 sm:grid-cols-2">
          <div className="rounded-3xl border border-violet-400/25 bg-gradient-to-b from-violet-600/20 to-transparent p-6">
            <Smartphone className="text-violet-300" size={30} />
            <h2 className="mt-3 text-xl font-black">على الهاتف</h2>
            <ol className="mt-3 list-decimal space-y-2 pr-5 text-sm leading-7 text-zinc-300">
              <li>اضغط زر التحميل أعلاه لتنزيل ملف APK.</li>
              <li>افتح الملف بعد اكتمال التنزيل واضغط تثبيت.</li>
              <li>اسمح بالتثبيت من المتصفح إن طلب الهاتف ذلك.</li>
            </ol>
          </div>
          <div className="rounded-3xl border border-fuchsia-400/25 bg-gradient-to-b from-fuchsia-600/20 to-transparent p-6">
            <Tv className="text-fuchsia-300" size={30} />
            <h2 className="mt-3 text-xl font-black">على التلفاز</h2>
            {FILM_DOWNLOADER_CODE ? (
              <ol className="mt-3 list-decimal space-y-2 pr-5 text-sm leading-7 text-zinc-300">
                <li>افتح تطبيق Downloader على التلفاز.</li>
                <li>
                  أدخل الكود{" "}
                  <span dir="ltr" className="rounded-lg bg-fuchsia-500/25 px-3 py-1 font-mono text-2xl font-black tracking-widest text-white ring-1 ring-fuchsia-300/50">{FILM_DOWNLOADER_CODE}</span>
                </li>
                <li>ثبّت التطبيق وافتحه بالريموت.</li>
              </ol>
            ) : (
              <ol className="mt-3 list-decimal space-y-2 pr-5 text-sm leading-7 text-zinc-300">
                <li>افتح تطبيق Downloader على التلفاز.</li>
                <li>
                  أدخل رابط التحميل مباشرة:{" "}
                  <span dir="ltr" className="break-all rounded-lg bg-white/10 px-2 py-0.5 font-mono text-[13px] font-bold text-white">anime-nova.top/nova-film.apk</span>
                </li>
                <li>ثبّت التطبيق وافتحه بالريموت. كود Downloader الخاص بنوفا فيلم يُضاف هنا قريباً.</li>
              </ol>
            )}
          </div>
        </section>

        {/* دعوة أخيرة */}
        <section className="mt-14 rounded-[32px] bg-gradient-to-l from-violet-700 via-purple-700 to-fuchsia-700 p-8 text-center shadow-2xl shadow-violet-950/60">
          <h2 className="text-2xl font-black">جاهز للمشاهدة؟</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-7 text-violet-100">
            حمّل نوفا فيلم الآن وأنشئ حسابك الخاص داخل التطبيق، فحسابه مستقل تماماً عن أنمي نوفا.
          </p>
          <a
            href={FILM_APK_URL}
            className="mt-6 inline-flex items-center gap-2 rounded-2xl bg-white px-8 py-3.5 text-base font-black text-violet-800 transition hover:bg-violet-50 active:scale-[0.98]"
          >
            <Download size={20} />
            تحميل نوفا فيلم <span dir="ltr">{FILM_VERSION}</span>
          </a>
          <p className="mt-5 text-sm font-bold text-violet-100">
            على التلفاز: افتح تطبيق Downloader وأدخل الكود{" "}
            <span dir="ltr" className="rounded-lg bg-white/20 px-3 py-1 font-mono text-xl font-black tracking-widest text-white">{FILM_DOWNLOADER_CODE}</span>
          </p>
        </section>

        <footer className="mt-10 text-center text-sm text-zinc-500">
          نوفا فيلم تطبيق مستقل بحساب خاص به، منفصل عن حساب أنمي نوفا.
        </footer>
      </main>
    </div>
  );
}
